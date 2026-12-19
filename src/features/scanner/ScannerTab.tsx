import {
  Camera,
  ExternalLink,
  Flashlight,
  Globe,
  Hammer,
  ImageUp,
  Lock,
  ScanLine,
  Sparkles,
  Star,
  Unlock,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GameItemIcon } from '../../components/GameItemIcon';
import { Sparkline } from '../../components/Sparkline';
import { LocalTesseractProvider } from '../../services/ocr/LocalTesseractProvider';
import type { ScanRawResult } from '../../services/ocr/OcrProvider';
import {
  areBoxesStable,
  boxJumpDistance,
  computeVisibleVideoWindow,
  detectTooltipInFrame,
  preprocessTooltipHeaderForOcr,
  smoothBox,
  type DetectedTooltip,
  type DetectedTooltipHint,
  type NormalizedBox,
} from '../../services/ocr/tooltipDetector';
import {
  hasQuestTextMarker,
  type BilingualFuzzyMatcher,
  type FuzzyMatchResult,
} from '../../services/search/fuzzyMatcher';
import { buildOfficialPoE2TradeUrl } from '../../services/trade/tradeUrl';
import {
  GAME_LANGUAGES,
  type EconomyItem,
  type GameLanguageCode,
  type LeagueEconomyData,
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
  leagueName: string;
  patch: string;
  gameLang: GameLanguageCode;
  onSelectGameLang: (lang: GameLanguageCode) => void;
  watchlist: WatchlistItem[];
  onToggleWatchlist: (item: EconomyItem) => void;
  onOpenInCrafting: (itemClassId?: string, baseId?: string) => void;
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

const AUTO_LOCK_HOLD_MS = 380;
const AUTO_LOCK_COOLDOWN_MS = 950;
const DETECT_FRAME_INTERVAL_MS = 66; // ~15 FPS responsive border tracking
const HEADER_MOTION_MAX_DIFF = 28; // Tolerates 60Hz TV scanline/ISO flicker while blocking real camera pans

/**
 * Fast mean luminance delta inside a normalized header box directly from the 144px detection buffer
 * (avoids extra canvas draw/getImageData calls on low-end mobile devices).
 */
function sampleHeaderPatch(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  box: NormalizedBox
): Uint8Array {
  const cols = 16;
  const rows = 6;
  const out = new Uint8Array(cols * rows);
  const x0 = Math.max(0, Math.min(width - 1, Math.round(box.x * width)));
  const y0 = Math.max(0, Math.min(height - 1, Math.round(box.y * height)));
  const bw = Math.max(1, Math.round(box.w * width));
  const bh = Math.max(1, Math.round(box.h * height));

  let k = 0;
  for (let r = 0; r < rows; r++) {
    const py = Math.min(height - 1, y0 + Math.floor(((r + 0.5) * bh) / rows));
    const rowOff = py * width;
    for (let c = 0; c < cols; c++) {
      const px = Math.min(width - 1, x0 + Math.floor(((c + 0.5) * bw) / cols));
      const idx = (rowOff + px) * 4;
      out[k++] = Math.round(rgba[idx] * 0.299 + rgba[idx + 1] * 0.587 + rgba[idx + 2] * 0.114);
    }
  }
  return out;
}

function patchMeanDiff(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 255;
  let sum = 0;
  for (let i = 0; i < len; i++) sum += Math.abs(a[i] - b[i]);
  return sum / len;
}

export function ScannerTab({
  matcher,
  economy,
  leagueName,
  patch,
  gameLang,
  onSelectGameLang,
  watchlist,
  onToggleWatchlist,
  onOpenInCrafting,
}: ScannerTabProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const detectCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const ocrProviderRef = useRef<LocalTesseractProvider | null>(null);

  // Track smoothed detected tooltip box & box-stability auto-lock without stale closure lag
  const latestDetectedRef = useRef<DetectedTooltip | null>(null);
  const missedFramesRef = useRef<number>(0);
  const stableAccumMsRef = useRef<number>(0);
  const stableAnchorBoxRef = useRef<NormalizedBox | null>(null);
  const prevHeaderPatchRef = useRef<Uint8Array | null>(null);
  const cooldownUntilRef = useRef<number>(0);
  const scanningLockRef = useRef<boolean>(false);
  const scanEpochRef = useRef<number>(0);

  const [cameraState, setCameraState] = useState<'starting' | 'active' | 'denied' | 'unavailable'>(
    'starting'
  );
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [ocrReady, setOcrReady] = useState(false);
  const [ocrStatus, setOcrStatus] = useState<string>('Aim at a PoE 2 tooltip');
  const [showDemoPopover, setShowDemoPopover] = useState(false);

  // Dynamic border-tracking reticle state
  const [trackedBox, setTrackedBox] = useState<NormalizedBox>(DEFAULT_IDLE_BOX);
  const [hasTooltipLock, setHasTooltipLock] = useState(false);
  const [detectedRarity, setDetectedRarity] = useState<DetectedTooltipHint>('unknown');
  const [lockProgress, setLockProgress] = useState(0);

  // Freeze-frame preview locked inside the frame while live camera keeps flowing behind
  const [frozenCapture, setFrozenCapture] = useState<{
    dataUrl: string;
    box: NormalizedBox;
    rarity: DetectedTooltipHint;
  } | null>(null);

  // Hardware torch + Pinch-to-zoom (hardware optical when available, smooth digital fallback otherwise)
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

  // Results & Swipeable Bottom Sheet
  const [lastRaw, setLastRaw] = useState<ScanRawResult | null>(null);
  const [matches, setMatches] = useState<FuzzyMatchResult[]>([]);
  const [selectedMatchIdx, setSelectedMatchIdx] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetDragY, setSheetDragY] = useState(0);
  const touchStartYRef = useRef<number | null>(null);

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
        // If user pinched beyond hardware max, apply remaining zoom digitally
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

  // Start rear camera
  const startCamera = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraState('unavailable');
      setCameraError('Camera API unavailable in this browser. Use Gallery or Test Tooltips.');
      return;
    }

    setCameraState('starting');
    setCameraError(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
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

  const processOcrResult = useCallback(
    (raw: ScanRawResult, rarityHint?: DetectedTooltipHint) => {
      setLastRaw(raw);
      setSelectedMatchIdx(0);
      if (!matcher) return;
      const found = matcher.matchOcrOutput(raw.text, raw.lines, rarityHint);
      if (found.length > 0) {
        setMatches(found);
        setSheetOpen(true);
        setSheetDragY(0);
        setShowDemoPopover(false);
        setOcrStatus(`Matched (${found[0].confidence}% • ${raw.durationMs}ms)`);
        return;
      }

      // If this is a green Quest Item not yet localized in our dictionary, show a clean Quest card instead of failing
      if (rarityHint === 'quest' || hasQuestTextMarker(raw.text)) {
        const cleanTitle =
          raw.lines
            .map((l) => l.trim())
            .find((l) => l.length >= 3 && !hasQuestTextMarker(l)) ?? 'Quest Item';
        const syntheticQuest: FuzzyMatchResult = {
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
        };
        setMatches([syntheticQuest]);
        setSheetOpen(true);
        setSheetDragY(0);
        setShowDemoPopover(false);
        setOcrStatus(`Quest Item (${raw.durationMs}ms)`);
        return;
      }

      setMatches([]);
      setFrozenCapture(null);
      stableAccumMsRef.current = 0;
      stableAnchorBoxRef.current = null;
      prevHeaderPatchRef.current = null;
      setLockProgress(0);
      cooldownUntilRef.current = performance.now() + AUTO_LOCK_COOLDOWN_MS;
      setOcrStatus('No match — hold closer to the item title');
    },
    [matcher]
  );

  // Freeze tooltip snapshot inside the frame & run local OCR on the cropped header strip
  const runScanFromVideo = useCallback(
    async (explicitDetected?: DetectedTooltip | null) => {
      const video = videoRef.current;
      const container = containerRef.current;
      const captureCanvas = captureCanvasRef.current;
      const provider = ocrProviderRef.current;
      if (
        !video ||
        !container ||
        !captureCanvas ||
        !provider ||
        video.readyState < 2 ||
        scanningLockRef.current
      ) {
        return;
      }

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return;

      const visible = computeVisibleVideoWindow(
        vw,
        vh,
        container.clientWidth,
        container.clientHeight,
        digitalZoomRef.current
      );

      const detected = explicitDetected ?? latestDetectedRef.current;
      const fullBox: NormalizedBox = detected?.box ?? DEFAULT_IDLE_BOX;
      const headerBox: NormalizedBox = detected?.headerBox ?? {
        x: DEFAULT_IDLE_BOX.x + 0.04,
        y: DEFAULT_IDLE_BOX.y,
        w: DEFAULT_IDLE_BOX.w - 0.08,
        h: Math.min(0.11, DEFAULT_IDLE_BOX.h * 0.45),
      };
      const rarityHint: DetectedTooltipHint = detected?.rarityHint ?? 'unknown';

      const scanEpoch = ++scanEpochRef.current;
      scanningLockRef.current = true;
      setIsScanning(true);
      setLockProgress(1);
      setOcrStatus('Locked! Tap frame to cancel');

      try {
        // 1) Capture crisp frozen snapshot of the FULL detected tooltip for the floating Lens frame
        const fullSx = visible.sx + fullBox.x * visible.sw;
        const fullSy = visible.sy + fullBox.y * visible.sh;
        const fullSw = Math.max(16, fullBox.w * visible.sw);
        const fullSh = Math.max(16, fullBox.h * visible.sh);

        const previewW = Math.min(480, Math.round(fullSw));
        const previewH = Math.max(16, Math.round((fullSh / fullSw) * previewW));
        captureCanvas.width = previewW;
        captureCanvas.height = previewH;
        const pCtx = captureCanvas.getContext('2d', { willReadFrequently: true });
        if (pCtx) {
          pCtx.drawImage(video, fullSx, fullSy, fullSw, fullSh, 0, 0, previewW, previewH);
          setFrozenCapture({
            dataUrl: captureCanvas.toDataURL('image/jpeg', 0.85),
            box: fullBox,
            rarity: rarityHint,
          });
        }

        // 2) Crop ONLY the tilt-safe header band at 420px (3-4x faster on mobile WASM with full accuracy)
        const hSx = visible.sx + headerBox.x * visible.sw;
        const hSy = visible.sy + headerBox.y * visible.sh;
        const hSw = Math.max(16, headerBox.w * visible.sw);
        const hSh = Math.max(12, headerBox.h * visible.sh);

        const ocrW = Math.min(500, Math.max(320, Math.round(hSw)));
        const ocrH = Math.max(24, Math.round((hSh / hSw) * ocrW));
        captureCanvas.width = ocrW;
        captureCanvas.height = ocrH;
        const ctx = captureCanvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;

        ctx.drawImage(video, hSx, hSy, hSw, hSh, 0, 0, ocrW, ocrH);
        const rawPixels = ctx.getImageData(0, 0, ocrW, ocrH);
        const processed = preprocessTooltipHeaderForOcr(rawPixels);

        const result = await provider.scan(processed);
        // Ignore stale result if the user tapped to cancel while WASM OCR was in-flight
        if (scanEpochRef.current !== scanEpoch) return;
        processOcrResult(result, rarityHint);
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
    [processOcrResult]
  );

  // Instant tap-to-cancel whenever a bad/partial frame was frozen
  const cancelActiveScan = useCallback(() => {
    scanEpochRef.current += 1;
    scanningLockRef.current = false;
    setIsScanning(false);
    setFrozenCapture(null);
    stableAccumMsRef.current = 0;
    stableAnchorBoxRef.current = null;
    prevHeaderPatchRef.current = null;
    setLockProgress(0);
    cooldownUntilRef.current = performance.now() + 650;
    setOcrStatus('Cancelled — re-aim at tooltip');
  }, []);

  // High-responsiveness ~15 FPS border-tracking + steady zero-click auto-lock loop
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

      // 144px-wide detection preserving true portrait aspect ratio (up to 320px tall on 9:20 phones)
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
      const found = detectTooltipInFrame(detRgba, detW, detH);

      if (found) {
        missedFramesRef.current = 0;
        const prev = latestDetectedRef.current;
        const smoothedBox = prev ? smoothBox(prev.box, found.box, 0.65) : found.box;
        const smoothedHeader = prev
          ? smoothBox(prev.headerBox, found.headerBox, 0.65)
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

        // Smooth Leaky-Integrator Zero-Click Auto-Lock:
        // Immune to 60Hz TV scanline flicker & single-frame jitter, while still blocking fast camera pans!
        if (now < cooldownUntilRef.current || found.confidence < 0.56) {
          stableAccumMsRef.current = 0;
          setLockProgress(0);
          prevHeaderPatchRef.current = null;
          return;
        }

        const currPatch = sampleHeaderPatch(detRgba, detW, detH, smoothedHeader);
        const motionDiff = prevHeaderPatchRef.current
          ? patchMeanDiff(prevHeaderPatchRef.current, currPatch)
          : 0;
        prevHeaderPatchRef.current = currPatch;

        const anchor = stableAnchorBoxRef.current;
        const jump = anchor ? boxJumpDistance(anchor, smoothedBox) : 1;
        const boxSteady = anchor ? areBoxesStable(anchor, smoothedBox, 0.04, 0.07) : false;
        const frameStill = motionDiff <= HEADER_MOTION_MAX_DIFF;

        if (!anchor || jump > 0.11) {
          // Significant camera move to a new area -> reset and re-anchor
          stableAnchorBoxRef.current = smoothedBox;
          stableAccumMsRef.current = 0;
          setLockProgress(0.05);
          setOcrStatus('Aligning tooltip borders...');
        } else if (boxSteady && frameStill) {
          // Smoothly accumulate lock stability; gently drift anchor with smoothedBox
          stableAnchorBoxRef.current = smoothBox(anchor, smoothedBox, 0.25);
          stableAccumMsRef.current += dt;
          const progress = Math.min(1, stableAccumMsRef.current / AUTO_LOCK_HOLD_MS);
          setLockProgress(progress);
          setOcrStatus('Locking tooltip...');

          if (stableAccumMsRef.current >= AUTO_LOCK_HOLD_MS) {
            stableAccumMsRef.current = 0;
            stableAnchorBoxRef.current = null;
            prevHeaderPatchRef.current = null;
            void runScanFromVideo(updated);
          }
        } else {
          // Single flicker/micro-tremor frame -> decay gently instead of wiping progress to zero
          stableAnchorBoxRef.current = smoothBox(anchor, smoothedBox, 0.35);
          stableAccumMsRef.current = Math.max(0, stableAccumMsRef.current - dt * 0.45);
          setLockProgress(Math.min(1, stableAccumMsRef.current / AUTO_LOCK_HOLD_MS));
          setOcrStatus('Hold steady...');
        }
      } else {
        missedFramesRef.current += 1;
        if (missedFramesRef.current >= 4) {
          latestDetectedRef.current = null;
          stableAccumMsRef.current = 0;
          stableAnchorBoxRef.current = null;
          prevHeaderPatchRef.current = null;
          setHasTooltipLock(false);
          setDetectedRarity('unknown');
          setLockProgress(0);
          setTrackedBox((prev) => smoothBox(prev, DEFAULT_IDLE_BOX, 0.35));
          setOcrStatus('Aim at a PoE 2 tooltip');
        }
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [cameraState, isPaused, isScanning, sheetOpen, runScanFromVideo]);

  // Gallery upload fallback — ALSO runs automatic PoE 2 tooltip border detection!
  const handleGalleryUpload = async (file: File | undefined) => {
    if (!file || !ocrProviderRef.current) return;
    scanningLockRef.current = true;
    setIsScanning(true);
    setShowDemoPopover(false);
    setOcrStatus('Detecting tooltip borders...');

    try {
      const bitmap = await createImageBitmap(file);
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

      // Show frozen detected tooltip preview while OCR runs
      if (detected) {
        const fx = detected.box.x * bitmap.width;
        const fy = detected.box.y * bitmap.height;
        const fw = detected.box.w * bitmap.width;
        const fh = detected.box.h * bitmap.height;
        canvas.width = Math.min(540, Math.max(120, Math.round(fw)));
        canvas.height = Math.max(60, Math.round((fh / Math.max(1, fw)) * canvas.width));
        ctx.drawImage(bitmap, fx, fy, fw, fh, 0, 0, canvas.width, canvas.height);
        setFrozenCapture({
          dataUrl: canvas.toDataURL('image/jpeg', 0.88),
          box: {
            x: 0.14,
            y: 0.16,
            w: 0.72,
            h: Math.min(0.42, Math.max(0.18, (fh / Math.max(1, fw)) * 0.55)),
          },
          rarity: detected.rarityHint,
        });
      }

      // Crop header strip if tooltip detected, otherwise full uploaded crop
      const hx = detected ? detected.headerBox.x * bitmap.width : 0;
      const hy = detected ? detected.headerBox.y * bitmap.height : 0;
      const hw = detected ? detected.headerBox.w * bitmap.width : bitmap.width;
      const hh = detected ? detected.headerBox.h * bitmap.height : bitmap.height;

      const ocrW = Math.min(500, Math.max(320, Math.round(hw)));
      const ocrH = Math.max(24, Math.round((hh / Math.max(1, hw)) * ocrW));
      canvas.width = ocrW;
      canvas.height = ocrH;
      ctx.drawImage(bitmap, hx, hy, hw, hh, 0, 0, ocrW, ocrH);

      setOcrStatus('Reading tooltip title...');
      const processed = preprocessTooltipHeaderForOcr(ctx.getImageData(0, 0, ocrW, ocrH));
      const result = await ocrProviderRef.current.scan(processed);
      processOcrResult(result, detected?.rarityHint);
    } catch (err) {
      setFrozenCapture(null);
      setOcrStatus(`Failed to read image: ${(err as Error).message}`);
    } finally {
      scanningLockRef.current = false;
      setIsScanning(false);
    }
  };

  // Pinch-to-Zoom touch handlers on the camera surface
  const handleCameraTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartDistRef.current = Math.hypot(dx, dy);
      pinchStartZoomRef.current = zoomLevelRef.current;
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
    processOcrResult({
      text: sampleText,
      lines: [sampleText],
      confidence: 98,
      durationMs: 9,
      provider: 'PoE 2 Tooltip Simulator',
    });
  };

  const dismissSheetAndFreeze = () => {
    setSheetOpen(false);
    setSheetDragY(0);
    setFrozenCapture(null);
    stableAccumMsRef.current = 0;
    stableAnchorBoxRef.current = null;
    prevHeaderPatchRef.current = null;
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

  const isWatchlisted = useMemo(() => {
    if (!matchedEconomyItem) return false;
    return watchlist.some((w) => w.itemId === matchedEconomyItem.id);
  }, [matchedEconomyItem, watchlist]);

  const handleTogglePause = () => {
    if (isPaused) {
      stableAccumMsRef.current = 0;
      stableAnchorBoxRef.current = null;
      prevHeaderPatchRef.current = null;
      setLockProgress(0);
      cooldownUntilRef.current = 0;
      setIsPaused(false);
      setOcrStatus('Auto-Scan active');
    } else {
      setIsPaused(true);
      setOcrStatus('Scanner paused');
    }
  };

  const activeFrameBox = frozenCapture?.box ?? trackedBox;
  const activeRarity = frozenCapture?.rarity ?? detectedRarity;
  const cornerColor = getCornerColor(activeRarity, isScanning, lockProgress > 0.25 && !frozenCapture);
  const divineRate = economy?.rates.divineInExalted ?? 300;

  return (
    <div
      ref={containerRef}
      onTouchStart={handleCameraTouchStart}
      onTouchMove={handleCameraTouchMove}
      onTouchEnd={handleCameraTouchEnd}
      className="fixed inset-x-0 top-0 z-20 overflow-hidden bg-[#060608] select-none touch-none"
      style={{ bottom: 'calc(58px + env(safe-area-inset-bottom, 0px))' }}
    >
      {/* Live Camera Feed (continues flowing smoothly behind frozen tooltip!) */}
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

      {/* Subtle Lens vignette (dims slightly when tooltip is frozen for reading focus) */}
      <div
        className={`pointer-events-none absolute inset-0 transition-colors duration-300 ${
          frozenCapture
            ? 'bg-black/45 backdrop-blur-[1.5px]'
            : 'bg-[radial-gradient(circle_at_center,transparent_32%,rgba(6,6,8,0.62)_100%)]'
        }`}
      />

      {/* Top Floating Pill HUD */}
      <div
        className="absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-2 px-3 pb-2"
        style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))' }}
      >
        {/* Status + Patch/League pill */}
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
                : 'Auto-Scan'}
            </div>
            <div className="truncate text-[10px] leading-tight text-white/60">
              PoE 2 v{patch} • {leagueName}
            </div>
          </div>
        </div>

        {/* Right Floating Pills: Game Language + Torch + Pause */}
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

      {/* Dynamic Border-Tracking Reticle + Frozen Tooltip Preview inside Frame */}
      <div
        className={`absolute z-20 transition-all duration-75 ease-out ${
          frozenCapture && isScanning ? 'pointer-events-auto' : 'pointer-events-none'
        }`}
        style={{
          left: `${(activeFrameBox.x * 100).toFixed(2)}%`,
          top: `${(activeFrameBox.y * 100).toFixed(2)}%`,
          width: `${(activeFrameBox.w * 100).toFixed(2)}%`,
          height: `${(activeFrameBox.h * 100).toFixed(2)}%`,
        }}
      >
        <div
          onClick={frozenCapture && isScanning ? cancelActiveScan : undefined}
          className={`relative h-full w-full overflow-hidden rounded-xl border transition-all duration-200 ${
            frozenCapture
              ? 'border-[#E5C682] shadow-[0_0_32px_rgba(200,164,93,0.5)]'
              : hasTooltipLock
              ? 'border-white/25 bg-black/5 shadow-[0_0_20px_rgba(200,164,93,0.22)]'
              : 'border-white/15'
          }`}
        >
          {/* Frozen Tooltip Snapshot locked in place while live background keeps moving! */}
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

          {/* Auto-lock stability progress bar along bottom edge of tracked tooltip */}
          {!frozenCapture && hasTooltipLock && (
            <div className="absolute inset-x-4 bottom-2 h-1 overflow-hidden rounded-full bg-black/50">
              <div
                className="h-full bg-gradient-to-r from-[#C8A45D] to-emerald-400 transition-all duration-75"
                style={{ width: `${Math.round(lockProgress * 100)}%` }}
              />
            </div>
          )}
        </div>

        {/* Floating status chip right beneath the dynamic frame (tappable to cancel mid-scan!) */}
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

      {/* Discreet Pinch-Zoom indicator pill (tap to reset to 1.0x) */}
      {zoomLevel > 1.05 && !sheetOpen && (
        <button
          type="button"
          onClick={() => void applyZoom(1)}
          className="absolute bottom-24 left-1/2 z-30 -translate-x-1/2 rounded-full border border-[#C8A45D]/50 bg-black/70 px-3 py-1 font-mono text-[11px] font-semibold text-[#E5C682] backdrop-blur-md active:scale-95"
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
        <div className="absolute inset-x-4 bottom-24 z-30 mx-auto max-w-sm rounded-2xl border border-[#C8A45D]/40 bg-[#141418]/95 p-3 shadow-2xl backdrop-blur-md">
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

      {/* Bottom Floating Lens Controls (Hands-free auto-lock + Pinch to zoom) */}
      {!sheetOpen && (
        <div className="absolute inset-x-0 bottom-4 z-30 flex flex-col items-center gap-2 px-4">
          {cameraState === 'active' && zoomLevel <= 1.05 && !frozenCapture && (
            <span className="text-[10px] text-white/50">
              Auto-locks steady tooltip • Pinch to zoom
            </span>
          )}

          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex h-10 items-center gap-1.5 rounded-full border border-white/15 bg-black/65 px-3.5 text-xs font-semibold text-white/90 backdrop-blur-md active:scale-95"
            >
              <ImageUp className="h-4 w-4 text-[#C8A45D]" />
              Gallery
            </button>

            <button
              type="button"
              disabled={isScanning || cameraState !== 'active'}
              onClick={() => void runScanFromVideo()}
              aria-label="Force instant scan"
              title="Force instant scan"
              className="flex h-12 w-12 items-center justify-center rounded-full border border-[#E5C682]/80 bg-[#C8A45D]/85 text-[#0B0B0D] shadow-[0_0_20px_rgba(200,164,93,0.35)] transition active:scale-90 disabled:opacity-45"
            >
              <ScanLine className={`h-5 w-5 ${isScanning ? 'animate-pulse' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => setShowDemoPopover((v) => !v)}
              className={`flex h-10 items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold backdrop-blur-md active:scale-95 ${
                showDemoPopover
                  ? 'border-[#C8A45D] bg-[#C8A45D]/25 text-[#E5C682]'
                  : 'border-white/15 bg-black/65 text-white/90'
              }`}
            >
              <Sparkles className="h-4 w-4 text-[#C8A45D]" />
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

      {/* Google Lens-style Swipeable Bottom Sheet (smooth slide-up & slide-down) */}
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
          className={`poe-tooltip-frame absolute inset-x-0 bottom-0 z-40 mx-auto max-w-2xl rounded-t-3xl border-b-0 px-4 pb-4 pt-2.5 will-change-transform ${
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

              <h2
                className={`poe-serif mt-0.5 truncate text-lg font-bold leading-tight ${getRarityColorClass(
                  activeMatch.entry.rarity,
                  activeMatch.entry.category
                )}`}
              >
                {activeMatch.entry.en}
              </h2>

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

          {matchedEconomyItem && (
            <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-[#2A2622] bg-[#0B0B0D]/85 px-3 py-2">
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

          <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-[#B9B1A3]">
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
            <div className="mt-3 grid grid-cols-2 gap-2">
              {matchedEconomyItem ? (
                <button
                  type="button"
                  onClick={() => onToggleWatchlist(matchedEconomyItem)}
                  className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition active:scale-95 ${
                    isWatchlisted
                      ? 'border-[#C8A45D] bg-[#C8A45D]/20 text-[#E5C682]'
                      : 'border-[#2A2622] bg-[#1A191E] text-[#E8E2D5]'
                  }`}
                >
                  <Star
                    className={`h-4 w-4 ${isWatchlisted ? 'fill-[#C8A45D] text-[#C8A45D]' : ''}`}
                  />
                  {isWatchlisted ? 'Watchlisted' : 'Add Watchlist'}
                </button>
              ) : activeMatch.entry.category === 'base' ? (
                <button
                  type="button"
                  onClick={() => {
                    dismissSheetAndFreeze();
                    onOpenInCrafting(activeMatch.entry.itemClass, activeMatch.entry.id);
                  }}
                  className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-[#C8A45D]/60 bg-[#C8A45D]/20 px-3 text-xs font-semibold text-[#E5C682] active:scale-95"
                >
                  <Hammer className="h-4 w-4" />
                  Crafting Helper
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    dismissSheetAndFreeze();
                    onOpenInCrafting();
                  }}
                  className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-[#2A2622] bg-[#1A191E] px-3 text-xs font-semibold text-[#D6CFC2] active:scale-95"
                >
                  <Hammer className="h-4 w-4" />
                  Open Crafting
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
                className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-[#C8A45D] px-3 text-xs font-bold text-[#0B0B0D] active:scale-95"
              >
                <ExternalLink className="h-4 w-4" />
                PoE 2 Trade
              </a>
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
