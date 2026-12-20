import {
  BookOpen,
  Camera,
  Check,
  ClipboardPlus,
  Coins,
  Copy,
  ExternalLink,
  Flashlight,
  Globe,
  Hammer,
  History,
  ImageUp,
  Lock,
  ScanLine,
  Sparkles,
  Star,
  TrendingUp,
  Unlock,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GameItemIcon } from '../../components/GameItemIcon';
import { Sparkline } from '../../components/Sparkline';
import type { ProfitBlueprint } from '../profit/types';
import { LocalTesseractProvider } from '../../services/ocr/LocalTesseractProvider';
import type { ScanRawResult } from '../../services/ocr/OcrProvider';
import {
  areBoxesEdgeStable,
  boxJumpDistance,
  computeVisibleVideoWindow,
  detectTooltipInFrame,
  patchMeanDiff,
  preprocessTooltipHeaderForOcr,
  sampleHeaderPatch3x3,
  smoothBoxAdaptive,
  type DetectedTooltip,
  type DetectedTooltipHint,
  type NormalizedBox,
} from '../../services/ocr/tooltipDetector';
import {
  hasQuestTextMarker,
  type BilingualFuzzyMatcher,
  type FuzzyMatchResult,
} from '../../services/search/fuzzyMatcher';
import { localStore } from '../../services/storage/localStore';
import { buildOfficialPoE2TradeUrl } from '../../services/trade/tradeUrl';
import {
  GAME_LANGUAGES,
  type DictionaryEntry,
  type EconomyCategory,
  type EconomyItem,
  type GameLanguageCode,
  type LeagueEconomyData,
  type ScanHistoryItem,
  type WatchlistItem,
} from '../../types/poe2';
import {
  CATEGORY_LABELS_EN,
  formatPriceSmart,
  getRarityBorderClass,
  getRarityColorClass,
} from '../../utils/formatters';

interface ScannerTabProps {
  matcher: BilingualFuzzyMatcher | null;
  economy: LeagueEconomyData | null;
  profitBlueprints?: ProfitBlueprint[];
  leagueName: string;
  patch: string;
  gameLang: GameLanguageCode;
  onSelectGameLang: (lang: GameLanguageCode) => void;
  watchlist: WatchlistItem[];
  onToggleWatchlist: (item: EconomyItem) => void;
  onOpenInCrafting: (itemClassId?: string, baseId?: string) => void;
  onOpenInGlossary?: (entryId: string) => void;
  onOpenInMarket?: (economyItemId: string) => void;
  onOpenInProfit?: (blueprintId: string) => void;
  onAddToPlanner?: (item: {
    economyItemId?: string;
    en: string;
    pt: string;
    category: EconomyCategory | 'custom';
    iconUrl?: string;
    notes?: string;
  }) => void;
}

const DEMO_TOOLTIP_IDS = [
  { id: 'u-tangletongue', label: 'Unique Spear' },
  { id: 'uniq-ingenuity', label: 'Unique Belt' },
  { id: 'c-scroll-of-wisdom', label: 'Currency' },
  { id: 'g-lightning-spear', label: 'Skill Gem' },
];

const DEFAULT_IDLE_BOX: NormalizedBox = {
  x: 0.12,
  y: 0.28,
  w: 0.76,
  h: 0.24,
};

function getCornerColor(
  hint: DetectedTooltipHint,
  isScanning: boolean,
  isStabilizing: boolean
): string {
  if (isScanning) return 'border-[#E5C682]';
  if (isStabilizing) return 'border-emerald-400';
  if (hint === 'unique') return 'border-[#E07A38]';
  if (hint === 'quest') return 'border-emerald-400';
  if (hint === 'gem') return 'border-[#2AD4CC]';
  if (hint === 'rare') return 'border-[#FFFF77]';
  if (hint === 'magic') return 'border-[#8888FF]';
  return 'border-[#E5C682]';
}

function getRarityPillLabel(hint: DetectedTooltipHint): string {
  if (hint === 'unique') return 'Unique tooltip';
  if (hint === 'quest') return 'Quest item';
  if (hint === 'gem') return 'Gem / Skill';
  if (hint === 'rare') return 'Rare tooltip';
  if (hint === 'magic') return 'Magic tooltip';
  return 'Tooltip detected';
}

const AUTO_LOCK_HOLD_MS = 450;
const AUTO_LOCK_COOLDOWN_MS = 950;
const DETECT_FRAME_INTERVAL_MS = 66; // ~15 FPS responsive border tracking
const HEADER_MOTION_MAX_DIFF = 36; // 3x3 box-averaged threshold (immune to TV flicker & text aliasing)
const OCR_TARGET_MAX_WIDTH = 380; // ~40% faster WASM LSTM on mobile ARM with crisp letter strokes

interface BufferedSharpCapture {
  headerImageData: ImageData;
  widerHeaderImageData: ImageData;
  previewImageData: ImageData;
  detected: DetectedTooltip;
  sharpness: number;
}

function drawDeskewedCrop(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceW: number,
  sourceH: number,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  outW: number,
  outH: number,
  tiltRad: number
): ImageData {
  if (Math.abs(tiltRad) <= 0.015) {
    canvas.width = outW;
    canvas.height = outH;
    ctx.clearRect(0, 0, outW, outH);
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, outW, outH);
    return ctx.getImageData(0, 0, outW, outH);
  }

  // Expand canvas height & source vertical window by (outW/2)*|sin(tilt)| so tilted title corners are NEVER clipped
  const extraPadPx = Math.ceil((outW / 2) * Math.abs(Math.sin(tiltRad)));
  const finalH = outH + extraPadPx * 2;
  const scaleY = outH / Math.max(1, sh);
  const desiredPadSrcY = extraPadPx / Math.max(0.01, scaleY);
  const clampedSy = Math.max(0, sy - desiredPadSrcY);
  const clampedBot = Math.min(sourceH, sy + sh + desiredPadSrcY);
  const clampedSh = Math.max(1, clampedBot - clampedSy);
  const clampedSx = Math.max(0, Math.min(sourceW - 1, sx));
  const clampedSw = Math.max(1, Math.min(sourceW - clampedSx, sw));

  const drawnH = Math.max(1, clampedSh * scaleY);
  const origCenterY = sy + sh / 2;
  const offsetY = (clampedSy - origCenterY) * scaleY;

  canvas.width = outW;
  canvas.height = finalH;
  ctx.save();
  ctx.fillStyle = '#08080a';
  ctx.fillRect(0, 0, outW, finalH);
  ctx.translate(outW / 2, finalH / 2);
  ctx.rotate(-tiltRad);
  ctx.drawImage(source, clampedSx, clampedSy, clampedSw, clampedSh, -outW / 2, offsetY, outW, drawnH);
  ctx.restore();
  return ctx.getImageData(0, 0, outW, finalH);
}

function expandHeaderBoxForRetry(box: NormalizedBox): NormalizedBox {
  const newX = Math.max(0, box.x - 0.025);
  const newY = Math.max(0, box.y - 0.038);
  const newW = Math.min(1 - newX, box.w + 0.05);
  const newH = Math.min(1 - newY, box.h * 1.48 + 0.038);
  return { x: newX, y: newY, w: newW, h: newH };
}

function computeAnointCost(
  emotions: [string, string, string] | undefined,
  economy: LeagueEconomyData | null
): { totalExalted: number; items: Array<{ name: string; priceEx: number; iconUrl?: string }> } | null {
  if (!emotions || emotions.length < 3) return null;
  const byEn = new Map(
    (economy?.items ?? []).map((i) => [i.en.toLowerCase(), i])
  );
  let totalExalted = 0;
  const items = emotions.map((name) => {
    const found = byEn.get(name.toLowerCase());
    const priceEx = found?.priceExalted ?? 0;
    totalExalted += priceEx;
    return { name, priceEx, iconUrl: found?.iconUrl };
  });
  return { totalExalted: Number(totalExalted.toFixed(2)), items };
}

export function ScannerTab({
  matcher,
  economy,
  profitBlueprints = [],
  leagueName,
  patch,
  gameLang,
  onSelectGameLang,
  watchlist,
  onToggleWatchlist,
  onOpenInCrafting,
  onOpenInGlossary,
  onOpenInMarket,
  onOpenInProfit,
  onAddToPlanner,
}: ScannerTabProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const detectCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const ocrProviderRef = useRef<LocalTesseractProvider | null>(null);

  // Track smoothed detected tooltip box & frozen-anchor stability auto-lock without stale closure lag
  const latestDetectedRef = useRef<DetectedTooltip | null>(null);
  const missedFramesRef = useRef<number>(0);
  const largeJumpFramesRef = useRef<number>(0);
  const stableAccumMsRef = useRef<number>(0);
  const stableAnchorBoxRef = useRef<NormalizedBox | null>(null);
  const prevHeaderPatchRef = useRef<Uint8Array | null>(null);
  const sharpBufferRef = useRef<BufferedSharpCapture[]>([]);
  const tapFocusRef = useRef<{ x: number; y: number; expiresAt: number } | null>(null);
  const cooldownUntilRef = useRef<number>(0);
  const scanningLockRef = useRef<boolean>(false);
  const scanEpochRef = useRef<number>(0);

  const [cameraState, setCameraState] = useState<'starting' | 'active' | 'denied' | 'unavailable'>(
    'starting'
  );
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanMode, setScanMode] = useState<'auto' | 'tap'>('auto');
  const [isPaused, setIsPaused] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [ocrReady, setOcrReady] = useState(false);
  const [ocrStatus, setOcrStatus] = useState<string>('Aim at a PoE 2 tooltip');
  const [showDemoPopover, setShowDemoPopover] = useState(false);
  const [tapRing, setTapRing] = useState<{ x: number; y: number; id: number } | null>(null);

  // Dynamic border-tracking reticle state + live ResizeObserver viewport dimensions
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [trackedBox, setTrackedBox] = useState<NormalizedBox>(DEFAULT_IDLE_BOX);
  const [hasTooltipLock, setHasTooltipLock] = useState(false);
  const [detectedRarity, setDetectedRarity] = useState<DetectedTooltipHint>('unknown');
  const [lockProgress, setLockProgress] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setViewportSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(el);
    }
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  // Freeze-frame preview locked inside the frame while live camera keeps flowing behind
  const [frozenCapture, setFrozenCapture] = useState<{
    dataUrl: string;
    box: NormalizedBox;
    rarity: DetectedTooltipHint;
  } | null>(null);

  // Hardware torch + Pinch-to-zoom
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchEnabled, setTorchEnabled] = useState(false);
  const hardwareZoomCapsRef = useRef<{ min: number; max: number } | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [digitalZoom, setDigitalZoom] = useState<number>(1);
  const zoomLevelRef = useRef<number>(1);
  const digitalZoomRef = useRef<number>(1);
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartZoomRef = useRef<number>(1);
  const trackRef = useRef<MediaStreamTrack | null>(null);

  // Results, Scan History & Swipeable Bottom Sheet
  const [lastRaw, setLastRaw] = useState<ScanRawResult | null>(null);
  const [matches, setMatches] = useState<FuzzyMatchResult[]>([]);
  const [selectedMatchIdx, setSelectedMatchIdx] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetDragY, setSheetDragY] = useState(0);
  const [copiedEn, setCopiedEn] = useState(false);
  const [addedToPlannerToast, setAddedToPlannerToast] = useState(false);
  const [scanHistory, setScanHistory] = useState<ScanHistoryItem[]>(() =>
    localStore.getScanHistory()
  );
  const touchStartYRef = useRef<number | null>(null);
  const didPinchRef = useRef<boolean>(false);

  // Pre-warm LocalTesseractProvider immediately on mount
  useEffect(() => {
    const provider = new LocalTesseractProvider(gameLang, (status, progress) => {
      if (status.includes('loading') || status.includes('initializing')) {
        if (progress >= 0.99) {
          setOcrReady(true);
        } else {
          setOcrStatus(`Warming up OCR (${Math.round(progress * 100)}%)...`);
        }
      } else if (status.includes('recognizing')) {
        setOcrReady(true);
        setOcrStatus(`Reading title (${Math.round(progress * 100)}%)...`);
      }
    });
    ocrProviderRef.current = provider;
    provider.preload();

    return () => {
      void provider.terminate();
      ocrProviderRef.current = null;
    };
  }, []);

  useEffect(() => {
    setOcrReady(false);
    void ocrProviderRef.current?.setLanguage(gameLang);
  }, [gameLang]);

  const applyZoom = useCallback(async (requestedZoom: number) => {
    const hwCaps = hardwareZoomCapsRef.current;
    const clamped = Math.max(1, Math.min(4, Number(requestedZoom.toFixed(2))));
    setZoomLevel(clamped);
    zoomLevelRef.current = clamped;

    const track = trackRef.current;
    if (track && hwCaps) {
      const hwTarget = Math.min(hwCaps.max, Math.max(hwCaps.min, clamped));
      try {
        await track.applyConstraints({
          advanced: [{ zoom: hwTarget } as MediaTrackConstraintSet],
        });
        const remDigital = clamped > hwTarget ? clamped / hwTarget : 1;
        setDigitalZoom(remDigital);
        digitalZoomRef.current = remDigital;
        return;
      } catch {
        // Fallback to pure digital zoom
      }
    }

    setDigitalZoom(clamped);
    digitalZoomRef.current = clamped;
  }, []);

  // Start rear camera (stops tracks cleanly if video.play() fails!)
  const startCamera = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraState('unavailable');
      setCameraError('Camera API unavailable in this browser. Use Gallery or Test Tooltips.');
      return;
    }

    setCameraState('starting');
    setCameraError(null);

    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });

      const video = videoRef.current;
      if (!video) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      video.srcObject = stream;
      await video.play();
      setCameraState('active');

      const track = stream.getVideoTracks()[0] ?? null;
      trackRef.current = track;

      if (track && typeof track.getCapabilities === 'function') {
        const caps = track.getCapabilities() as MediaTrackCapabilities & {
          torch?: boolean;
          zoom?: { min: number; max: number; step?: number };
        };
        setTorchSupported(Boolean(caps.torch));
        if (caps.zoom && caps.zoom.max > caps.zoom.min) {
          hardwareZoomCapsRef.current = {
            min: caps.zoom.min,
            max: Math.min(caps.zoom.max, 4),
          };
        }
      }
    } catch (err) {
      stream?.getTracks().forEach((t) => t.stop());
      trackRef.current = null;
      setCameraState('denied');
      setCameraError(
        err instanceof Error
          ? `Camera permission blocked (${err.name}). Open via HTTPS or use Gallery / Test.`
          : 'Camera permission denied.'
      );
    }
  }, []);

  useEffect(() => {
    void startCamera();
    return () => {
      const video = videoRef.current;
      const stream = video?.srcObject as MediaStream | null;
      stream?.getTracks().forEach((t) => t.stop());
      trackRef.current = null;
    };
  }, [startCamera]);

  const recordMatchHistory = useCallback(
    (entry: DictionaryEntry) => {
      const eco = economy?.items.find(
        (i) => i.dictionaryId === entry.id || i.en.toLowerCase() === entry.en.toLowerCase()
      );
      const next = localStore.addScanHistoryItem({
        id: `sh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        entryId: entry.id,
        en: entry.en,
        pt: entry.pt,
        category: entry.category,
        rarity: entry.rarity,
        iconUrl: eco?.iconUrl ?? entry.iconUrl,
        priceExalted: eco?.priceExalted,
        scannedAt: new Date().toISOString(),
      });
      setScanHistory(next);
    },
    [economy]
  );

  const matchRawOcr = useCallback(
    (raw: ScanRawResult, rarityHint?: DetectedTooltipHint): FuzzyMatchResult[] => {
      if (!matcher) return [];
      const found = matcher.matchOcrOutput(raw.text, raw.lines, rarityHint);
      if (found.length > 0) return found;

      if (rarityHint === 'quest' || hasQuestTextMarker(raw.text)) {
        const cleanTitle =
          raw.lines
            .map((l) => l.trim())
            .find((l) => l.length >= 3 && !hasQuestTextMarker(l)) ?? 'Quest Item';
        return [
          {
            entry: {
              id: `quest-detected-${cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
              en: cleanTitle,
              pt: cleanTitle,
              category: 'quest',
              descriptionEn:
                'Path of Exile 2 Quest Item. Not tradeable — turn in to the corresponding Act NPC.',
              tags: ['quest'],
            },
            localizedName: cleanTitle,
            score: 0.15,
            confidence: 85,
            matchedText: cleanTitle,
          },
        ];
      }

      return [];
    },
    [matcher]
  );

  const commitScanOutcome = useCallback(
    (raw: ScanRawResult, found: FuzzyMatchResult[]) => {
      setLastRaw(raw);
      setSelectedMatchIdx(0);
      setCopiedEn(false);
      setAddedToPlannerToast(false);

      if (found.length > 0) {
        setMatches(found);
        setSheetOpen(true);
        setSheetDragY(0);
        setShowDemoPopover(false);
        setOcrStatus(
          found[0].entry.category === 'quest'
            ? `Quest Item (${raw.durationMs}ms)`
            : `Matched (${found[0].confidence}% • ${raw.durationMs}ms)`
        );
        if (found[0].entry.category !== 'quest') {
          recordMatchHistory(found[0].entry);
        }
        return;
      }

      setMatches([]);
      setFrozenCapture(null);
      stableAccumMsRef.current = 0;
      stableAnchorBoxRef.current = null;
      prevHeaderPatchRef.current = null;
      sharpBufferRef.current = [];
      setLockProgress(0);
      cooldownUntilRef.current = performance.now() + AUTO_LOCK_COOLDOWN_MS;
      setOcrStatus('No match — hold closer to the item title');
    },
    [recordMatchHistory]
  );

  // Capture both tight deskewed header + wider retry header from the live video frame at the exact detection moment
  const captureFrameBundle = useCallback(
    (detected: DetectedTooltip): BufferedSharpCapture | null => {
      const video = videoRef.current;
      const container = containerRef.current;
      const captureCanvas = captureCanvasRef.current;
      if (!video || !container || !captureCanvas || video.readyState < 2 || !video.videoWidth) {
        return null;
      }
      const ctx = captureCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;

      const visible = computeVisibleVideoWindow(
        video.videoWidth,
        video.videoHeight,
        container.clientWidth,
        container.clientHeight,
        digitalZoomRef.current
      );
      const tiltRad = detected.tiltRad ?? 0;

      // 1) Preview pixels of full tooltip (defer JPEG encoding until final lock!)
      const fullSx = visible.sx + detected.box.x * visible.sw;
      const fullSy = visible.sy + detected.box.y * visible.sh;
      const fullSw = Math.max(16, detected.box.w * visible.sw);
      const fullSh = Math.max(16, detected.box.h * visible.sh);
      const previewW = Math.min(440, Math.round(fullSw));
      const previewH = Math.max(16, Math.round((fullSh / fullSw) * previewW));
      captureCanvas.width = previewW;
      captureCanvas.height = previewH;
      ctx.drawImage(video, fullSx, fullSy, fullSw, fullSh, 0, 0, previewW, previewH);
      const previewImageData = ctx.getImageData(0, 0, previewW, previewH);

      // 2) Deskewed tight header crop (max 380px for snappy mobile WASM OCR)
      const cropHeader = (box: NormalizedBox): ImageData => {
        const hSx = visible.sx + box.x * visible.sw;
        const hSy = visible.sy + box.y * visible.sh;
        const hSw = Math.max(16, box.w * visible.sw);
        const hSh = Math.max(12, box.h * visible.sh);
        const ocrW = Math.min(OCR_TARGET_MAX_WIDTH, Math.max(260, Math.round(hSw)));
        const ocrH = Math.max(24, Math.round((hSh / hSw) * ocrW));
        return drawDeskewedCrop(
          captureCanvas,
          ctx,
          video,
          video.videoWidth,
          video.videoHeight,
          hSx,
          hSy,
          hSw,
          hSh,
          ocrW,
          ocrH,
          tiltRad
        );
      };

      const headerImageData = cropHeader(detected.headerBox);
      const widerHeaderImageData = cropHeader(expandHeaderBoxForRetry(detected.headerBox));

      return {
        headerImageData,
        widerHeaderImageData,
        previewImageData,
        detected,
        sharpness: detected.sharpness ?? 0,
      };
    },
    []
  );

  // Run local OCR (either on the sharpest buffered frame from auto-lock or an immediate manual capture)
  const runScanFromCapture = useCallback(
    async (buffered?: BufferedSharpCapture | null, explicitDetected?: DetectedTooltip | null) => {
      const provider = ocrProviderRef.current;
      if (!provider || scanningLockRef.current) return;

      let bundle = buffered ?? null;
      if (!bundle) {
        const fallbackDet: DetectedTooltip = explicitDetected ??
          latestDetectedRef.current ?? {
            box: DEFAULT_IDLE_BOX,
            headerBox: {
              x: DEFAULT_IDLE_BOX.x + 0.04,
              y: DEFAULT_IDLE_BOX.y,
              w: DEFAULT_IDLE_BOX.w - 0.08,
              h: Math.min(0.12, DEFAULT_IDLE_BOX.h * 0.5),
            },
            confidence: 0.7,
            rarityHint: 'unknown',
          };
        bundle = captureFrameBundle(fallbackDet);
      }
      if (!bundle) return;

      const scanEpoch = ++scanEpochRef.current;
      scanningLockRef.current = true;
      setIsScanning(true);
      setLockProgress(1);
      setOcrStatus('Locked! Tap frame to cancel');

      // Subtle haptic lock confirmation on supported Android phones
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(12);
        } catch {
          // ignore
        }
      }

      // Encode the frozen preview JPEG once on lock (not during the 15 FPS rAF loop!)
      let previewDataUrl = '';
      const previewCanvas = captureCanvasRef.current;
      if (previewCanvas) {
        previewCanvas.width = bundle.previewImageData.width;
        previewCanvas.height = bundle.previewImageData.height;
        const pCtx = previewCanvas.getContext('2d');
        if (pCtx) {
          pCtx.putImageData(bundle.previewImageData, 0, 0);
          previewDataUrl = previewCanvas.toDataURL('image/jpeg', 0.84);
        }
      }

      setFrozenCapture({
        dataUrl: previewDataUrl,
        box: bundle.detected.box,
        rarity: bundle.detected.rarityHint,
      });

      try {
        // Pass 1: Crisp deskewed header crop
        const processed1 = preprocessTooltipHeaderForOcr(bundle.headerImageData);
        const result1 = await provider.scan(processed1);
        if (scanEpochRef.current !== scanEpoch) return;

        const found1 = matchRawOcr(result1, bundle.detected.rarityHint);
        if (found1.length > 0) {
          commitScanOutcome(result1, found1);
          return;
        }

        // Silent Pass 2: Wider + shifted-up crop recovery in case ornate title sat slightly above headerBox!
        setOcrStatus('Refining title crop...');
        const processed2 = preprocessTooltipHeaderForOcr(bundle.widerHeaderImageData);
        const result2 = await provider.scan(processed2);
        if (scanEpochRef.current !== scanEpoch) return;

        const found2 = matchRawOcr(result2, bundle.detected.rarityHint);
        commitScanOutcome(found2.length > 0 ? result2 : result1, found2);
      } catch (err) {
        if (scanEpochRef.current !== scanEpoch) return;
        setFrozenCapture(null);
        cooldownUntilRef.current = performance.now() + AUTO_LOCK_COOLDOWN_MS;
        setOcrStatus(`OCR error: ${(err as Error).message}`);
      } finally {
        if (scanEpochRef.current === scanEpoch) {
          scanningLockRef.current = false;
          setIsScanning(false);
        }
      }
    },
    [captureFrameBundle, matchRawOcr, commitScanOutcome]
  );

  const cancelActiveScan = useCallback(() => {
    scanEpochRef.current += 1;
    scanningLockRef.current = false;
    setIsScanning(false);
    setFrozenCapture(null);
    stableAccumMsRef.current = 0;
    stableAnchorBoxRef.current = null;
    prevHeaderPatchRef.current = null;
    sharpBufferRef.current = [];
    setLockProgress(0);
    cooldownUntilRef.current = performance.now() + 650;
    setOcrStatus('Cancelled — re-aim at tooltip');
  }, []);

  // High-responsiveness ~15 FPS border-tracking + frozen-anchor sharpest-frame zero-click auto-lock loop
  useEffect(() => {
    if (cameraState !== 'active' || isPaused || sheetOpen || isScanning) return;

    let rafId = 0;
    let lastTick = 0;
    let cancelled = false;

    const tick = (now: number) => {
      if (cancelled) return;
      rafId = window.requestAnimationFrame(tick);

      if (now - lastTick < DETECT_FRAME_INTERVAL_MS) return;
      const dt = lastTick > 0 ? Math.min(140, now - lastTick) : DETECT_FRAME_INTERVAL_MS;
      lastTick = now;

      const video = videoRef.current;
      const container = containerRef.current;
      const detectCanvas = detectCanvasRef.current;
      if (
        !video ||
        !container ||
        !detectCanvas ||
        video.readyState < 2 ||
        !video.videoWidth ||
        scanningLockRef.current
      ) {
        return;
      }

      const visible = computeVisibleVideoWindow(
        video.videoWidth,
        video.videoHeight,
        container.clientWidth,
        container.clientHeight,
        digitalZoomRef.current
      );

      const detW = 144;
      const detH = Math.max(
        90,
        Math.min(
          320,
          Math.round((container.clientHeight / Math.max(1, container.clientWidth)) * detW)
        )
      );
      if (detectCanvas.width !== detW || detectCanvas.height !== detH) {
        detectCanvas.width = detW;
        detectCanvas.height = detH;
      }
      const dCtx = detectCanvas.getContext('2d', { willReadFrequently: true });
      if (!dCtx) return;

      dCtx.drawImage(video, visible.sx, visible.sy, visible.sw, visible.sh, 0, 0, detW, detH);
      const detRgba = dCtx.getImageData(0, 0, detW, detH).data;

      const activeFocus =
        tapFocusRef.current && now < tapFocusRef.current.expiresAt
          ? { x: tapFocusRef.current.x, y: tapFocusRef.current.y }
          : null;

      const found = detectTooltipInFrame(detRgba, detW, detH, {
        prevBox: latestDetectedRef.current?.box ?? null,
        focusPoint: activeFocus,
      });

      if (found) {
        missedFramesRef.current = 0;
        const prev = latestDetectedRef.current;

        // 2-frame snap guard: a single bogus frame jump cannot teleport the reticle!
        const isLargeJump = prev ? boxJumpDistance(prev.box, found.box) > 0.16 : false;
        if (isLargeJump) {
          largeJumpFramesRef.current += 1;
        } else {
          largeJumpFramesRef.current = 0;
        }
        const allowSnap = largeJumpFramesRef.current >= 2;

        const smoothedBox = prev ? smoothBoxAdaptive(prev.box, found.box, allowSnap) : found.box;
        const smoothedHeader = prev
          ? smoothBoxAdaptive(prev.headerBox, found.headerBox, allowSnap)
          : found.headerBox;

        const updated: DetectedTooltip = {
          ...found,
          box: smoothedBox,
          headerBox: smoothedHeader,
        };
        latestDetectedRef.current = updated;
        setTrackedBox(smoothedBox);
        setHasTooltipLock(true);
        setDetectedRarity(found.rarityHint);

        // In Tap-to-Scan mode, track borders smoothly without auto-firing OCR
        if (scanMode === 'tap') {
          stableAccumMsRef.current = 0;
          stableAnchorBoxRef.current = null;
          sharpBufferRef.current = [];
          setLockProgress(0);
          setOcrStatus(
            found.topClipped
              ? 'Move slightly back — title near top'
              : 'Tap tooltip or button to scan'
          );
          return;
        }

        // Reset anchor & buffer cleanly on cooldown or low confidence
        if (now < cooldownUntilRef.current || found.confidence < 0.56) {
          stableAccumMsRef.current = 0;
          stableAnchorBoxRef.current = null;
          prevHeaderPatchRef.current = null;
          sharpBufferRef.current = [];
          setLockProgress(0);
          return;
        }

        // Zero-Clip Top Guard: hold off auto-lock while bright title strokes touch top edge!
        if (found.topClipped) {
          stableAccumMsRef.current = Math.max(0, stableAccumMsRef.current - dt * 0.6);
          sharpBufferRef.current = [];
          setLockProgress(Math.min(1, stableAccumMsRef.current / AUTO_LOCK_HOLD_MS));
          setOcrStatus('Move slightly back — title near top');
          return;
        }

        const currPatch = sampleHeaderPatch3x3(detRgba, detW, detH, smoothedHeader);
        const motionDiff = prevHeaderPatchRef.current
          ? patchMeanDiff(prevHeaderPatchRef.current, currPatch)
          : 0;
        prevHeaderPatchRef.current = currPatch;

        const anchor = stableAnchorBoxRef.current;
        const jump = anchor ? boxJumpDistance(anchor, smoothedBox) : 1;
        // Strict per-edge stability against the FROZEN anchor (never drifts!)
        const edgeSteady = anchor ? areBoxesEdgeStable(anchor, smoothedBox) : false;
        const frameStill = motionDiff <= HEADER_MOTION_MAX_DIFF;

        if (!anchor || jump > 0.1) {
          stableAnchorBoxRef.current = smoothedBox;
          stableAccumMsRef.current = 0;
          sharpBufferRef.current = [];
          setLockProgress(0.05);
          setOcrStatus('Aligning tooltip borders...');
        } else if (edgeSteady && frameStill) {
          // Anchor stays FROZEN while stability accumulates!
          stableAccumMsRef.current += dt;
          const progress = Math.min(1, stableAccumMsRef.current / AUTO_LOCK_HOLD_MS);
          setLockProgress(progress);
          setOcrStatus('Locking tooltip...');

          // Capture into 3-frame sharpest ring buffer using the EXACT current frame's un-lagged `found` box!
          if (progress >= 0.35) {
            const snap = captureFrameBundle(found);
            if (snap) {
              const buf = sharpBufferRef.current;
              buf.push(snap);
              if (buf.length > 3) buf.shift();
            }
          }

          if (stableAccumMsRef.current >= AUTO_LOCK_HOLD_MS) {
            // Pick the sharpest buffered capture (eliminates EMA-lag vs live-frame mismatch!)
            const buf = sharpBufferRef.current;
            let sharpest: BufferedSharpCapture | null = null;
            for (const item of buf) {
              if (!sharpest || item.sharpness > sharpest.sharpness) {
                sharpest = item;
              }
            }
            stableAccumMsRef.current = 0;
            stableAnchorBoxRef.current = null;
            prevHeaderPatchRef.current = null;
            sharpBufferRef.current = [];
            void runScanFromCapture(sharpest, found);
          }
        } else {
          // Single tremor frame decays progress gently; if anchor drifted too far, reset anchor
          stableAccumMsRef.current = Math.max(0, stableAccumMsRef.current - dt * 0.55);
          if (stableAccumMsRef.current === 0) {
            stableAnchorBoxRef.current = smoothedBox;
            sharpBufferRef.current = [];
          }
          setLockProgress(Math.min(1, stableAccumMsRef.current / AUTO_LOCK_HOLD_MS));
          setOcrStatus('Hold steady...');
        }
      } else {
        missedFramesRef.current += 1;
        largeJumpFramesRef.current = 0;
        if (missedFramesRef.current >= 4) {
          latestDetectedRef.current = null;
          stableAccumMsRef.current = 0;
          stableAnchorBoxRef.current = null;
          prevHeaderPatchRef.current = null;
          sharpBufferRef.current = [];
          setHasTooltipLock(false);
          setDetectedRarity('unknown');
          setLockProgress(0);
          setTrackedBox((prev) => smoothBoxAdaptive(prev, DEFAULT_IDLE_BOX, false));
          setOcrStatus('Aim at a PoE 2 tooltip');
        }
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [cameraState, isPaused, isScanning, sheetOpen, scanMode, captureFrameBundle, runScanFromCapture]);

  // Gallery upload fallback — fixed ImageBitmap.close() leak + scanEpoch/scanningLock guard + 2nd-pass retry
  const handleGalleryUpload = async (file: File | undefined) => {
    if (!file || !ocrProviderRef.current || scanningLockRef.current) return;
    const scanEpoch = ++scanEpochRef.current;
    scanningLockRef.current = true;
    setIsScanning(true);
    setShowDemoPopover(false);
    setOcrStatus('Detecting tooltip borders...');

    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file);
      if (scanEpochRef.current !== scanEpoch) return;

      const detCanvas = detectCanvasRef.current ?? document.createElement('canvas');
      const detW = 160;
      const detH = Math.max(60, Math.round((bitmap.height / Math.max(1, bitmap.width)) * detW));
      detCanvas.width = detW;
      detCanvas.height = detH;
      const dCtx = detCanvas.getContext('2d', { willReadFrequently: true });
      let detected: DetectedTooltip | null = null;
      if (dCtx) {
        dCtx.drawImage(bitmap, 0, 0, detW, detH);
        detected = detectTooltipInFrame(dCtx.getImageData(0, 0, detW, detH).data, detW, detH);
      }

      const canvas = captureCanvasRef.current ?? document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      if (detected) {
        const fx = detected.box.x * bitmap.width;
        const fy = detected.box.y * bitmap.height;
        const fw = detected.box.w * bitmap.width;
        const fh = detected.box.h * bitmap.height;
        canvas.width = Math.min(480, Math.max(120, Math.round(fw)));
        canvas.height = Math.max(60, Math.round((fh / Math.max(1, fw)) * canvas.width));
        ctx.drawImage(bitmap, fx, fy, fw, fh, 0, 0, canvas.width, canvas.height);
        setFrozenCapture({
          dataUrl: canvas.toDataURL('image/jpeg', 0.86),
          box: {
            x: 0.14,
            y: 0.16,
            w: 0.72,
            h: Math.min(0.42, Math.max(0.18, (fh / Math.max(1, fw)) * 0.55)),
          },
          rarity: detected.rarityHint,
        });
      }

      const cropBitmapBox = (box: NormalizedBox | null): ImageData => {
        const hx = box ? box.x * bitmap!.width : 0;
        const hy = box ? box.y * bitmap!.height : 0;
        const hw = box ? box.w * bitmap!.width : bitmap!.width;
        const hh = box ? box.h * bitmap!.height : bitmap!.height;
        const ocrW = Math.min(OCR_TARGET_MAX_WIDTH, Math.max(260, Math.round(hw)));
        const ocrH = Math.max(24, Math.round((hh / Math.max(1, hw)) * ocrW));
        return drawDeskewedCrop(
          canvas,
          ctx,
          bitmap!,
          bitmap!.width,
          bitmap!.height,
          hx,
          hy,
          hw,
          hh,
          ocrW,
          ocrH,
          detected?.tiltRad ?? 0
        );
      };

      const pass1Pixels = cropBitmapBox(detected?.headerBox ?? null);
      const pass2Pixels = detected
        ? cropBitmapBox(expandHeaderBoxForRetry(detected.headerBox))
        : null;

      // Release GPU ImageBitmap immediately once pixels are copied!
      bitmap.close();
      bitmap = null;

      setOcrStatus('Reading tooltip title...');
      const result1 = await ocrProviderRef.current.scan(preprocessTooltipHeaderForOcr(pass1Pixels));
      if (scanEpochRef.current !== scanEpoch) return;

      const found1 = matchRawOcr(result1, detected?.rarityHint);
      if (found1.length > 0 || !pass2Pixels) {
        commitScanOutcome(result1, found1);
        return;
      }

      setOcrStatus('Refining title crop...');
      const result2 = await ocrProviderRef.current.scan(preprocessTooltipHeaderForOcr(pass2Pixels));
      if (scanEpochRef.current !== scanEpoch) return;
      const found2 = matchRawOcr(result2, detected?.rarityHint);
      commitScanOutcome(found2.length > 0 ? result2 : result1, found2);
    } catch (err) {
      if (scanEpochRef.current !== scanEpoch) return;
      setFrozenCapture(null);
      setOcrStatus(`Failed to read image: ${(err as Error).message}`);
    } finally {
      bitmap?.close();
      if (scanEpochRef.current === scanEpoch) {
        scanningLockRef.current = false;
        setIsScanning(false);
      }
    }
  };

  // Pinch-to-Zoom + Tap-on-Tooltip to anchor/capture
  const handleCameraTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      didPinchRef.current = true;
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartDistRef.current = Math.hypot(dx, dy);
      pinchStartZoomRef.current = zoomLevelRef.current;
    } else if (e.touches.length === 1) {
      didPinchRef.current = false;
    }
  };

  const handleCameraTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartDistRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const ratio = dist / Math.max(20, pinchStartDistRef.current);
      void applyZoom(pinchStartZoomRef.current * ratio);
    }
  };

  const handleCameraTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length < 2) {
      pinchStartDistRef.current = null;
    }
  };

  const handleViewportTap = (e: React.MouseEvent<HTMLDivElement>) => {
    if (didPinchRef.current || sheetOpen || isScanning || cameraState !== 'active') return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, select, input, [data-scanner-hud="true"]')) return;

    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));

    tapFocusRef.current = { x: nx, y: ny, expiresAt: performance.now() + 3500 };
    const ringId = Date.now();
    setTapRing({ x: nx, y: ny, id: ringId });
    window.setTimeout(() => {
      setTapRing((curr) => (curr?.id === ringId ? null : curr));
    }, 650);

    // In Tap mode, tapping inside the tracked tooltip fires capture; tapping outside re-anchors onto another tooltip!
    if (scanMode === 'tap' && latestDetectedRef.current) {
      const b = latestDetectedRef.current.box;
      const pad = 0.04;
      const insideCurrent =
        nx >= b.x - pad &&
        nx <= b.x + b.w + pad &&
        ny >= b.y - pad &&
        ny <= b.y + b.h + pad;
      if (insideCurrent) {
        void runScanFromCapture(null, latestDetectedRef.current);
      }
    }
  };

  const toggleTorch = async () => {
    const track = trackRef.current;
    if (!track || !torchSupported) return;
    const next = !torchEnabled;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchEnabled(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleSimulateItem = (entryId: string) => {
    const localized = matcher?.getLocalizedName(entryId, '') ?? '';
    const sampleText = localized || entryId;
    const raw: ScanRawResult = {
      text: sampleText,
      lines: [sampleText],
      confidence: 98,
      durationMs: 9,
      provider: 'PoE 2 Tooltip Simulator',
    };
    commitScanOutcome(raw, matchRawOcr(raw));
  };

  const handleOpenHistoryItem = (item: ScanHistoryItem) => {
    if (!matcher) return;
    const results = matcher.search(item.en, { limit: 3 });
    const exact =
      results.find((r) => (item.entryId ? r.entry.id === item.entryId : false)) ??
      results.find((r) => r.entry.en.toLowerCase() === item.en.toLowerCase()) ??
      results[0];
    if (!exact) return;
    setMatches([exact]);
    setSelectedMatchIdx(0);
    setLastRaw(null);
    setSheetOpen(true);
    setSheetDragY(0);
    setCopiedEn(false);
    setAddedToPlannerToast(false);
  };

  const dismissSheetAndFreeze = () => {
    setSheetOpen(false);
    setSheetDragY(0);
    setFrozenCapture(null);
    stableAccumMsRef.current = 0;
    stableAnchorBoxRef.current = null;
    prevHeaderPatchRef.current = null;
    sharpBufferRef.current = [];
    setLockProgress(0);
    cooldownUntilRef.current = performance.now() + AUTO_LOCK_COOLDOWN_MS;
    setOcrStatus('Aim at a PoE 2 tooltip');
  };

  const handleSheetTouchStart = (e: React.TouchEvent) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleSheetTouchMove = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null) return;
    const delta = (e.touches[0]?.clientY ?? 0) - touchStartYRef.current;
    if (delta > 0) setSheetDragY(delta);
  };

  const handleSheetTouchEnd = () => {
    if (sheetDragY > 75) {
      dismissSheetAndFreeze();
    } else {
      setSheetDragY(0);
    }
    touchStartYRef.current = null;
  };

  const activeMatch = matches[selectedMatchIdx] ?? null;

  const matchedEconomyItem = useMemo<EconomyItem | null>(() => {
    if (!activeMatch || !economy) return null;
    const entry = activeMatch.entry;
    return (
      economy.items.find(
        (i) => i.dictionaryId === entry.id || i.en.toLowerCase() === entry.en.toLowerCase()
      ) ?? null
    );
  }, [activeMatch, economy]);

  // Check if scanned Base item is a Profit Crafting meta blueprint!
  const matchedProfitBlueprint = useMemo<ProfitBlueprint | null>(() => {
    if (!activeMatch || activeMatch.entry.category !== 'base' || profitBlueprints.length === 0) {
      return null;
    }
    const lower = activeMatch.entry.en.toLowerCase();
    return profitBlueprints.find((bp) => bp.baseItemEn.toLowerCase() === lower) ?? null;
  }, [activeMatch, profitBlueprints]);

  // Check if scanned Notable has Patch 1.0.0 Liquid Emotion instilling recipe
  const activeAnointCost = useMemo(
    () => computeAnointCost(activeMatch?.entry.anointEmotionsEn, economy),
    [activeMatch, economy]
  );

  const isWatchlisted = useMemo(() => {
    if (!matchedEconomyItem) return false;
    return watchlist.some((w) => w.itemId === matchedEconomyItem.id);
  }, [matchedEconomyItem, watchlist]);

  const handleTogglePause = () => {
    if (isPaused) {
      stableAccumMsRef.current = 0;
      stableAnchorBoxRef.current = null;
      prevHeaderPatchRef.current = null;
      sharpBufferRef.current = [];
      setLockProgress(0);
      cooldownUntilRef.current = 0;
      setIsPaused(false);
      setOcrStatus(scanMode === 'auto' ? 'Auto-Scan active' : 'Tap tooltip to scan');
    } else {
      setIsPaused(true);
      setOcrStatus('Scanner paused');
    }
  };

  const handleCopyEnglish = async () => {
    if (!activeMatch) return;
    try {
      await navigator.clipboard.writeText(activeMatch.entry.en);
      setCopiedEn(true);
      window.setTimeout(() => setCopiedEn(false), 1500);
    } catch {
      // Fallback for non-HTTPS clipboard restrictions
    }
  };

  const handleAddActiveToPlanner = () => {
    if (!activeMatch || !onAddToPlanner) return;
    onAddToPlanner({
      economyItemId: matchedEconomyItem?.id,
      en: activeMatch.entry.en,
      pt: activeMatch.entry.pt,
      category: matchedEconomyItem?.category ?? 'custom',
      iconUrl: matchedEconomyItem?.iconUrl ?? activeMatch.entry.iconUrl,
      notes: 'Added from Live Lens',
    });
    setAddedToPlannerToast(true);
    window.setTimeout(() => setAddedToPlannerToast(false), 1600);
  };

  const activeFrameBox = frozenCapture?.box ?? trackedBox;
  const activeRarity = frozenCapture?.rarity ?? detectedRarity;
  const cornerColor = getCornerColor(activeRarity, isScanning, lockProgress > 0.25 && !frozenCapture);
  const divineRate = economy?.rates.divineInExalted ?? 300;

  // Compute GPU pixel transform for zero-jitter reticle rendering (synced via ResizeObserver!)
  const containerW = viewportSize.w;
  const containerH = viewportSize.h;
  const reticleStyle: React.CSSProperties =
    containerW > 0 && containerH > 0
      ? {
          transform: `translate3d(${(activeFrameBox.x * containerW).toFixed(1)}px, ${(
            activeFrameBox.y * containerH
          ).toFixed(1)}px, 0)`,
          width: `${(activeFrameBox.w * containerW).toFixed(1)}px`,
          height: `${(activeFrameBox.h * containerH).toFixed(1)}px`,
        }
      : {
          left: `${(activeFrameBox.x * 100).toFixed(2)}%`,
          top: `${(activeFrameBox.y * 100).toFixed(2)}%`,
          width: `${(activeFrameBox.w * 100).toFixed(2)}%`,
          height: `${(activeFrameBox.h * 100).toFixed(2)}%`,
        };

  return (
    <div
      ref={containerRef}
      onClick={handleViewportTap}
      onTouchStart={handleCameraTouchStart}
      onTouchMove={handleCameraTouchMove}
      onTouchEnd={handleCameraTouchEnd}
      className="fixed inset-x-0 top-0 z-20 overflow-hidden bg-[#060608] select-none touch-none"
      style={{ bottom: 'calc(58px + env(safe-area-inset-bottom, 0px))' }}
    >
      {/* Live Camera Feed */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        style={
          digitalZoom > 1.01
            ? { transform: `scale(${digitalZoom})`, transformOrigin: 'center center' }
            : undefined
        }
        className={`h-full w-full object-cover transition-opacity duration-300 ${
          cameraState === 'active' ? 'opacity-100' : 'opacity-15'
        }`}
      />

      {/* Hidden processing canvases */}
      <canvas ref={detectCanvasRef} className="hidden" />
      <canvas ref={captureCanvasRef} className="hidden" />
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          void handleGalleryUpload(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* Tap-to-Anchor Visual Pulse */}
      {tapRing && (
        <div
          className="pointer-events-none absolute z-20 -ml-6 -mt-6 h-12 w-12 animate-ping rounded-full border-2 border-[#E5C682]"
          style={{
            left: `${(tapRing.x * 100).toFixed(1)}%`,
            top: `${(tapRing.y * 100).toFixed(1)}%`,
          }}
        />
      )}

      {/* Subtle Lens vignette */}
      <div
        className={`pointer-events-none absolute inset-0 transition-colors duration-300 ${
          frozenCapture
            ? 'bg-black/45 backdrop-blur-[1.5px]'
            : 'bg-[radial-gradient(circle_at_center,transparent_32%,rgba(6,6,8,0.62)_100%)]'
        }`}
      />

      {/* Top Floating Pill HUD */}
      <div
        data-scanner-hud="true"
        className="absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-2 px-3 pb-2"
        style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))' }}
      >
        <div className="flex min-w-0 items-center gap-2 rounded-full border border-white/15 bg-black/60 px-3 py-1.5 backdrop-blur-md">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              isScanning
                ? 'animate-ping bg-[#E5C682]'
                : isPaused
                ? 'bg-zinc-500'
                : hasTooltipLock
                ? 'bg-emerald-400'
                : ocrReady
                ? 'bg-[#C8A45D]'
                : 'animate-pulse bg-amber-400'
            }`}
          />
          <div className="min-w-0">
            <div className="truncate text-[11px] font-semibold leading-tight text-[#F4E6C3]">
              {isScanning
                ? 'Scanning locked frame...'
                : isPaused
                ? 'Paused'
                : hasTooltipLock
                ? getRarityPillLabel(detectedRarity)
                : scanMode === 'auto'
                ? 'Auto-Scan'
                : 'Tap-to-Scan'}
            </div>
            <div className="truncate text-[10px] leading-tight text-white/60">
              PoE 2 v{patch} • {leagueName}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="flex items-center gap-1 rounded-full border border-white/15 bg-black/60 px-2.5 py-1 backdrop-blur-md">
            <Globe className="h-3.5 w-3.5 text-[#C8A45D]" />
            <select
              aria-label="Console Game Language"
              value={gameLang}
              onChange={(e) => onSelectGameLang(e.target.value as GameLanguageCode)}
              className="h-7 bg-transparent text-[11px] font-semibold text-[#E5C682] focus:outline-none"
            >
              {GAME_LANGUAGES.map((opt) => (
                <option key={opt.code} value={opt.code} className="bg-[#141418] text-[#E8E2D5]">
                  {opt.code === 'en' ? 'EN' : `${opt.shortLabel}→EN`}
                </option>
              ))}
            </select>
          </div>

          {torchSupported && (
            <button
              type="button"
              onClick={() => void toggleTorch()}
              aria-label="Toggle flashlight"
              className={`flex h-9 w-9 items-center justify-center rounded-full border backdrop-blur-md transition active:scale-95 ${
                torchEnabled
                  ? 'border-[#C8A45D] bg-[#C8A45D] text-[#0B0B0D]'
                  : 'border-white/15 bg-black/60 text-[#E5C682]'
              }`}
            >
              <Flashlight className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={handleTogglePause}
            aria-label={isPaused ? 'Resume auto-scan' : 'Pause auto-scan'}
            className={`flex h-9 w-9 items-center justify-center rounded-full border backdrop-blur-md transition active:scale-95 ${
              isPaused
                ? 'border-[#C8A45D] bg-[#C8A45D]/25 text-[#E5C682]'
                : 'border-white/15 bg-black/60 text-white/85'
            }`}
          >
            {isPaused ? <Unlock className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Dynamic GPU-Composited Border-Tracking Reticle + Frozen Tooltip Preview */}
      <div
        className={`absolute left-0 top-0 z-20 will-change-transform ${
          frozenCapture && isScanning ? 'pointer-events-auto' : 'pointer-events-none'
        }`}
        style={reticleStyle}
      >
        <div
          onClick={frozenCapture && isScanning ? cancelActiveScan : undefined}
          className={`relative h-full w-full overflow-hidden rounded-xl border transition-colors duration-150 ${
            frozenCapture
              ? 'border-[#E5C682] shadow-[0_0_32px_rgba(200,164,93,0.5)]'
              : hasTooltipLock
              ? 'border-white/25 bg-black/5 shadow-[0_0_20px_rgba(200,164,93,0.22)]'
              : 'border-white/15'
          }`}
        >
          {frozenCapture && (
            <>
              <img
                src={frozenCapture.dataUrl}
                alt="Frozen tooltip capture"
                className="h-full w-full object-cover"
              />
              {isScanning && (
                <>
                  <div className="poe-scan-beam absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-transparent via-[#E5C682]/60 to-transparent" />
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      cancelActiveScan();
                    }}
                    aria-label="Cancel scan"
                    className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full border border-white/25 bg-black/75 text-white backdrop-blur-md active:scale-90"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </>
          )}

          {/* PoE 2 Diegetic Gold / Rarity Corner Brackets */}
          <span
            className={`absolute left-0 top-0 h-6 w-6 rounded-tl-xl border-l-[3px] border-t-[3px] transition-colors ${cornerColor}`}
          />
          <span
            className={`absolute right-0 top-0 h-6 w-6 rounded-tr-xl border-r-[3px] border-t-[3px] transition-colors ${cornerColor}`}
          />
          <span
            className={`absolute bottom-0 left-0 h-6 w-6 rounded-bl-xl border-b-[3px] border-l-[3px] transition-colors ${cornerColor}`}
          />
          <span
            className={`absolute bottom-0 right-0 h-6 w-6 rounded-br-xl border-b-[3px] border-r-[3px] transition-colors ${cornerColor}`}
          />

          {!frozenCapture && hasTooltipLock && scanMode === 'auto' && (
            <div className="absolute inset-x-4 bottom-2 h-1 overflow-hidden rounded-full bg-black/50">
              <div
                className="h-full bg-gradient-to-r from-[#C8A45D] to-emerald-400"
                style={{ width: `${Math.round(lockProgress * 100)}%` }}
              />
            </div>
          )}
        </div>

        {/* Floating status chip right beneath the dynamic frame */}
        {!sheetOpen && (
          <div className="mt-2.5 flex justify-center">
            {isScanning ? (
              <button
                type="button"
                onClick={cancelActiveScan}
                className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-[#E5C682]/40 bg-black/75 px-3.5 py-1 text-[11px] font-medium text-[#F4E6C3] backdrop-blur-md active:scale-95"
              >
                <span>{ocrStatus}</span>
                <span className="text-white/50">•</span>
                <span className="font-semibold text-rose-300">Cancel</span>
              </button>
            ) : (
              <span className="rounded-full border border-white/10 bg-black/65 px-3 py-1 text-[11px] font-medium text-[#E8E2D5]/95 backdrop-blur-md">
                {ocrStatus}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Discreet Pinch-Zoom indicator pill */}
      {zoomLevel > 1.05 && !sheetOpen && (
        <button
          data-scanner-hud="true"
          type="button"
          onClick={() => void applyZoom(1)}
          className="absolute bottom-32 left-1/2 z-30 -translate-x-1/2 rounded-full border border-[#C8A45D]/50 bg-black/70 px-3 py-1 font-mono text-[11px] font-semibold text-[#E5C682] backdrop-blur-md active:scale-95"
        >
          {zoomLevel.toFixed(1)}x • Reset
        </button>
      )}

      {/* Fallback overlay when camera is denied or unavailable */}
      {cameraState !== 'active' && !sheetOpen && !frozenCapture && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#0B0B0D]/80 px-6 text-center backdrop-blur-xs">
          <div className="flex h-14 w-14 items-center justify-center rounded-full border border-[#C8A45D]/40 bg-[#141418]">
            <Camera className="h-7 w-7 text-[#C8A45D]" />
          </div>
          <p className="max-w-xs text-xs leading-relaxed text-[#CFC7B8]">
            {cameraState === 'starting'
              ? 'Starting rear camera...'
              : cameraError ?? 'Camera unavailable.'}
          </p>
          {cameraState !== 'starting' && (
            <button
              type="button"
              onClick={() => void startCamera()}
              className="rounded-full border border-[#C8A45D]/60 bg-[#C8A45D]/20 px-4 py-2 text-xs font-semibold text-[#E5C682] active:scale-95"
            >
              Retry Camera
            </button>
          )}
        </div>
      )}

      {/* Floating Demo Popover */}
      {showDemoPopover && !sheetOpen && (
        <div
          data-scanner-hud="true"
          className="absolute inset-x-4 bottom-28 z-30 mx-auto max-w-sm rounded-2xl border border-[#C8A45D]/40 bg-[#141418]/95 p-3 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-[#E5C682]">
              <Sparkles className="h-3.5 w-3.5 text-[#C8A45D]" />
              Simulate PoE 2 Tooltip ({gameLang})
            </span>
            <button
              type="button"
              onClick={() => setShowDemoPopover(false)}
              aria-label="Close test popover"
              className="flex h-6 w-6 items-center justify-center rounded-full text-[#9E9587]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-1.5">
            {DEMO_TOOLTIP_IDS.map((sample) => (
              <button
                key={sample.id}
                type="button"
                onClick={() => handleSimulateItem(sample.id)}
                className="rounded-xl border border-[#2A2622] bg-[#0B0B0D] px-2.5 py-2 text-left text-xs font-medium text-[#E8E2D5] active:scale-95"
              >
                <div className="truncate font-semibold text-[#E5C682]">{sample.label}</div>
                <div className="truncate text-[10px] text-[#9E9587]">
                  {matcher?.getLocalizedName(sample.id, sample.label) ?? sample.label}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Bottom Floating Lens Controls + Recent Scan History Strip */}
      {!sheetOpen && (
        <div
          data-scanner-hud="true"
          className="absolute inset-x-0 bottom-3 z-30 flex flex-col items-center gap-2 px-3"
        >
          {/* Compact Recent Scan History Strip */}
          {scanHistory.length > 0 && !frozenCapture && (
            <div className="flex w-full max-w-md items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
              <span className="flex shrink-0 items-center gap-1 rounded-full border border-white/10 bg-black/60 px-2 py-1 text-[10px] text-[#9E9587] backdrop-blur-md">
                <History className="h-3 w-3 text-[#C8A45D]" />
                Recent
              </span>
              {scanHistory.slice(0, 8).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleOpenHistoryItem(item)}
                  className="flex shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-black/70 px-2.5 py-1 text-[11px] font-medium text-[#E8E2D5] backdrop-blur-md active:scale-95"
                >
                  <span className="max-w-[110px] truncate">{item.en}</span>
                  {typeof item.priceExalted === 'number' && item.priceExalted > 0 && (
                    <span className="font-mono text-[10px] font-semibold text-[#E5C682]">
                      {formatPriceSmart(item.priceExalted, divineRate).primary}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center justify-center gap-2">
            {/* Auto / Tap mode toggle */}
            <button
              type="button"
              onClick={() => {
                const next = scanMode === 'auto' ? 'tap' : 'auto';
                setScanMode(next);
                stableAccumMsRef.current = 0;
                stableAnchorBoxRef.current = null;
                setLockProgress(0);
                setOcrStatus(next === 'auto' ? 'Aim at a PoE 2 tooltip' : 'Tap tooltip to scan');
              }}
              className={`flex h-9 items-center gap-1 rounded-full border px-3 text-[11px] font-semibold backdrop-blur-md active:scale-95 ${
                scanMode === 'auto'
                  ? 'border-emerald-500/45 bg-emerald-950/60 text-emerald-300'
                  : 'border-[#C8A45D]/50 bg-black/70 text-[#E5C682]'
              }`}
              title="Toggle Auto-Lock vs Manual Tap-to-Scan"
            >
              {scanMode === 'auto' ? 'Auto' : 'Tap'}
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex h-9 items-center gap-1.5 rounded-full border border-white/15 bg-black/65 px-3 text-xs font-semibold text-white/90 backdrop-blur-md active:scale-95"
            >
              <ImageUp className="h-3.5 w-3.5 text-[#C8A45D]" />
              Gallery
            </button>

            <button
              type="button"
              disabled={isScanning || cameraState !== 'active'}
              onClick={() => void runScanFromCapture()}
              aria-label="Force instant scan"
              title="Force instant scan"
              className="flex h-12 w-12 items-center justify-center rounded-full border border-[#E5C682]/80 bg-[#C8A45D]/90 text-[#0B0B0D] shadow-[0_0_20px_rgba(200,164,93,0.35)] transition active:scale-90 disabled:opacity-45"
            >
              <ScanLine className={`h-5 w-5 ${isScanning ? 'animate-pulse' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => setShowDemoPopover((v) => !v)}
              className={`flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold backdrop-blur-md active:scale-95 ${
                showDemoPopover
                  ? 'border-[#C8A45D] bg-[#C8A45D]/25 text-[#E5C682]'
                  : 'border-white/15 bg-black/65 text-white/90'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 text-[#C8A45D]" />
              Test
            </button>
          </div>
        </div>
      )}

      {/* Backdrop tap-to-dismiss when Result Bottom Sheet is open */}
      <button
        type="button"
        aria-label="Dismiss result sheet"
        aria-hidden={!sheetOpen}
        tabIndex={sheetOpen ? 0 : -1}
        onClick={dismissSheetAndFreeze}
        className={`absolute inset-0 z-30 bg-black/40 transition-opacity duration-200 ${
          sheetOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
        }`}
      />

      {/* Google Lens-style Swipeable Result Sheet */}
      {activeMatch && (
        <div
          onTouchStart={handleSheetTouchStart}
          onTouchMove={handleSheetTouchMove}
          onTouchEnd={handleSheetTouchEnd}
          aria-hidden={!sheetOpen}
          style={{
            transform: sheetOpen
              ? `translate3d(0, ${sheetDragY}px, 0)`
              : 'translate3d(0, 105%, 0)',
            transition:
              sheetDragY > 0
                ? 'none'
                : sheetOpen
                ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'
                : 'transform 180ms cubic-bezier(0.4, 0, 1, 1)',
          }}
          className={`poe-tooltip-frame absolute inset-x-0 bottom-0 z-40 mx-auto max-h-[82%] max-w-2xl overflow-y-auto rounded-t-3xl border-b-0 px-4 pb-4 pt-2.5 will-change-transform ${
            sheetOpen ? 'pointer-events-auto' : 'pointer-events-none'
          } ${getRarityBorderClass(
            activeMatch.entry.rarity,
            activeMatch.entry.category
          )}`}
        >
          {/* Swipe Handle */}
          <div className="mb-2.5 flex items-center justify-center">
            <div className="h-1 w-10 rounded-full bg-white/25" />
          </div>

          <div className="flex items-start gap-3">
            <GameItemIcon
              src={matchedEconomyItem?.iconUrl ?? activeMatch.entry.iconUrl}
              alt={activeMatch.entry.en}
              rarity={activeMatch.entry.rarity}
              category={activeMatch.entry.category}
              size="lg"
            />

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded bg-[#1E1C21] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#C8A45D]">
                  {CATEGORY_LABELS_EN[activeMatch.entry.category]}
                </span>
                <span className="text-[10px] text-[#9E9587]">
                  {activeMatch.confidence}% match
                  {lastRaw ? ` • ${lastRaw.durationMs}ms` : ''}
                </span>
              </div>

              <div className="mt-0.5 flex items-center gap-1.5">
                <h2
                  className={`poe-serif truncate text-lg font-bold leading-tight ${getRarityColorClass(
                    activeMatch.entry.rarity,
                    activeMatch.entry.category
                  )}`}
                >
                  {activeMatch.entry.en}
                </h2>
                <button
                  type="button"
                  onClick={() => void handleCopyEnglish()}
                  title="Copy English name"
                  aria-label="Copy English name"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[#2A2622] bg-[#0B0B0D]/80 text-[#9E9587] hover:text-[#E5C682] active:scale-90"
                >
                  {copiedEn ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>

              {gameLang !== 'en' &&
                activeMatch.localizedName.toLowerCase() !== activeMatch.entry.en.toLowerCase() && (
                  <p className="truncate text-xs font-medium text-[#D6CFC2]">
                    {activeMatch.localizedName}
                  </p>
                )}

              {activeMatch.entry.baseTypeEn && (
                <p className="text-[11px] text-[#8E867A]">{activeMatch.entry.baseTypeEn}</p>
              )}
            </div>

            <button
              type="button"
              onClick={dismissSheetAndFreeze}
              aria-label="Close result"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#2A2622] bg-[#0B0B0D]/80 text-[#9E9587] active:scale-95"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Profit Craft Meta Base Alert Banner */}
          {matchedProfitBlueprint && onOpenInProfit && (
            <button
              type="button"
              onClick={() => {
                dismissSheetAndFreeze();
                onOpenInProfit(matchedProfitBlueprint.id);
              }}
              className="mt-2.5 flex w-full items-center justify-between gap-2 rounded-xl border border-[#C8A45D]/50 bg-[#C8A45D]/14 px-3 py-2 text-left active:scale-[0.98]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Coins className="h-4 w-4 shrink-0 text-[#E5C682]" />
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#E5C682]">
                    Profit Craft Meta Base
                  </div>
                  <div className="truncate text-xs font-semibold text-[#F3EDE2]">
                    {matchedProfitBlueprint.titleEn} (ilvl {matchedProfitBlueprint.minIlvl}+)
                  </div>
                </div>
              </div>
              <span className="shrink-0 rounded-lg bg-[#C8A45D] px-2 py-1 text-[10px] font-bold text-[#0B0B0D]">
                Open Recipe
              </span>
            </button>
          )}

          {/* Passive Notable Liquid Emotion Instilling Recipe + Live Cost */}
          {activeAnointCost && (
            <div className="mt-2.5 rounded-xl border border-indigo-400/30 bg-indigo-950/25 px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
                  Instill Recipe (Liquid Emotions)
                </span>
                {activeAnointCost.totalExalted > 0 && (
                  <span className="font-mono text-xs font-bold text-[#E5C682]">
                    {formatPriceSmart(activeAnointCost.totalExalted, divineRate).primary}
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {activeAnointCost.items.map((emo, idx) => (
                  <span
                    key={`${emo.name}-${idx}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/25 bg-[#0B0B0D]/80 px-2 py-0.5 text-[11px] font-medium text-indigo-100"
                  >
                    {emo.iconUrl && (
                      <img src={emo.iconUrl} alt="" className="h-3.5 w-3.5 object-contain" />
                    )}
                    {emo.name.replace(/^(Diluted |Concentrated |Potent )?Liquid /i, '')}
                  </span>
                ))}
              </div>
            </div>
          )}

          {matchedEconomyItem && (
            <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#2A2622] bg-[#0B0B0D]/85 px-3 py-2">
              <div>
                <div className="text-[10px] uppercase tracking-wide text-[#9E9587]">
                  Avg Price ({leagueName})
                </div>
                <div className="flex items-baseline gap-2">
                  <span className="text-base font-bold text-[#E5C682]">
                    {formatPriceSmart(matchedEconomyItem.priceExalted, divineRate).primary}
                  </span>
                  <span className="text-xs text-[#9E9587]">
                    {formatPriceSmart(matchedEconomyItem.priceExalted, divineRate).secondary}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <span
                  className={`text-xs font-bold ${
                    matchedEconomyItem.change7d >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {matchedEconomyItem.change7d >= 0 ? '+' : ''}
                  {matchedEconomyItem.change7d.toFixed(1)}%
                </span>
                <Sparkline
                  data={matchedEconomyItem.sparkline7d}
                  positive={matchedEconomyItem.change7d >= 0}
                  width={74}
                  height={24}
                />
              </div>
            </div>
          )}

          <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-[#B9B1A3]">
            {activeMatch.entry.descriptionEn}
          </p>

          {activeMatch.entry.category === 'quest' ? (
            <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/35 px-3 py-2.5">
              <span className="text-xs font-medium text-emerald-300">
                Quest Item — Not tradeable
              </span>
              <button
                type="button"
                onClick={dismissSheetAndFreeze}
                className="rounded-lg border border-emerald-400/50 bg-emerald-500/20 px-3 py-1 text-xs font-semibold text-emerald-200 active:scale-95"
              >
                Scan Next
              </button>
            </div>
          ) : (
            <div className="mt-3 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                {matchedEconomyItem ? (
                  <button
                    type="button"
                    onClick={() => onToggleWatchlist(matchedEconomyItem)}
                    className={`flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition active:scale-95 ${
                      isWatchlisted
                        ? 'border-[#C8A45D] bg-[#C8A45D]/20 text-[#E5C682]'
                        : 'border-[#2A2622] bg-[#1A191E] text-[#E8E2D5]'
                    }`}
                  >
                    <Star
                      className={`h-4 w-4 ${isWatchlisted ? 'fill-[#C8A45D] text-[#C8A45D]' : ''}`}
                    />
                    {isWatchlisted ? 'Watchlisted' : 'Watchlist'}
                  </button>
                ) : activeMatch.entry.category === 'base' ? (
                  <button
                    type="button"
                    onClick={() => {
                      dismissSheetAndFreeze();
                      onOpenInCrafting(activeMatch.entry.itemClass, activeMatch.entry.id);
                    }}
                    className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-[#C8A45D]/60 bg-[#C8A45D]/20 px-3 text-xs font-semibold text-[#E5C682] active:scale-95"
                  >
                    <Hammer className="h-4 w-4" />
                    Open in Forge
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      dismissSheetAndFreeze();
                      onOpenInCrafting();
                    }}
                    className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-[#2A2622] bg-[#1A191E] px-3 text-xs font-semibold text-[#D6CFC2] active:scale-95"
                  >
                    <Hammer className="h-4 w-4" />
                    Forge
                  </button>
                )}

                <a
                  href={buildOfficialPoE2TradeUrl({
                    leagueName,
                    itemNameEn: activeMatch.entry.en,
                    baseTypeEn: activeMatch.entry.baseTypeEn,
                    isUnique: activeMatch.entry.category === 'unique',
                  })}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-[#C8A45D] px-3 text-xs font-bold text-[#0B0B0D] active:scale-95"
                >
                  <ExternalLink className="h-4 w-4" />
                  PoE 2 Trade
                </a>
              </div>

              {/* Cross-Tab Glue Row: Details (Glossary) + Market + +Planner */}
              <div className="flex items-center gap-1.5">
                {onOpenInGlossary && (
                  <button
                    type="button"
                    onClick={() => {
                      dismissSheetAndFreeze();
                      onOpenInGlossary(activeMatch.entry.id);
                    }}
                    className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-[#2A2622] bg-[#0B0B0D] py-2 text-[11px] font-semibold text-[#D6CFC2] active:scale-95"
                  >
                    <BookOpen className="h-3.5 w-3.5 text-[#C8A45D]" />
                    Details
                  </button>
                )}
                {matchedEconomyItem && onOpenInMarket && (
                  <button
                    type="button"
                    onClick={() => {
                      dismissSheetAndFreeze();
                      onOpenInMarket(matchedEconomyItem.id);
                    }}
                    className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-[#2A2622] bg-[#0B0B0D] py-2 text-[11px] font-semibold text-[#D6CFC2] active:scale-95"
                  >
                    <TrendingUp className="h-3.5 w-3.5 text-[#C8A45D]" />
                    Market
                  </button>
                )}
                {onAddToPlanner && (
                  <button
                    type="button"
                    onClick={handleAddActiveToPlanner}
                    className={`flex flex-1 items-center justify-center gap-1 rounded-xl border py-2 text-[11px] font-semibold active:scale-95 ${
                      addedToPlannerToast
                        ? 'border-emerald-500/50 bg-emerald-950/40 text-emerald-300'
                        : 'border-[#2A2622] bg-[#0B0B0D] text-[#D6CFC2]'
                    }`}
                  >
                    {addedToPlannerToast ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        Added
                      </>
                    ) : (
                      <>
                        <ClipboardPlus className="h-3.5 w-3.5 text-[#C8A45D]" />
                        + Planner
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          )}

          {matches.length > 1 && (
            <div className="mt-2.5 flex items-center gap-1.5 overflow-x-auto pt-0.5 no-scrollbar">
              <span className="shrink-0 text-[10px] text-[#8E867A]">Other matches:</span>
              {matches.map((m, idx) => (
                <button
                  key={m.entry.id}
                  type="button"
                  onClick={() => setSelectedMatchIdx(idx)}
                  className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${
                    idx === selectedMatchIdx
                      ? 'border-[#C8A45D] bg-[#C8A45D]/20 text-[#E5C682]'
                      : 'border-[#2A2622] bg-[#141418] text-[#9E9587]'
                  }`}
                >
                  {m.entry.en}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
