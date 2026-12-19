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
  ZoomIn,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GameItemIcon } from '../../components/GameItemIcon';
import { Sparkline } from '../../components/Sparkline';
import {
  FrameStabilityTracker,
  preprocessImageDataForOcr,
  type StabilitySample,
} from '../../services/ocr/frameStability';
import { LocalTesseractProvider } from '../../services/ocr/LocalTesseractProvider';
import type { ScanRawResult } from '../../services/ocr/OcrProvider';
import type {
  BilingualFuzzyMatcher,
  FuzzyMatchResult,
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
  { id: 'uniq-ingenuity', label: 'Unique Belt' },
  { id: 'curr-perfect-jewellers-orb', label: "Jeweller's Orb" },
  { id: 'omen-whittling', label: 'Ritual Omen' },
  { id: 'base-attuned-wand', label: 'Wand Base' },
];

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
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const ocrProviderRef = useRef<LocalTesseractProvider | null>(null);
  const stabilityRef = useRef<FrameStabilityTracker>(
    new FrameStabilityTracker({
      diffThreshold: 9.5,
      rearmMovementThreshold: 15,
      stableDurationMs: 350,
      cooldownMs: 1600,
    })
  );

  const [cameraState, setCameraState] = useState<'starting' | 'active' | 'denied' | 'unavailable'>(
    'starting'
  );
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [ocrStatus, setOcrStatus] = useState<string>('Point at an item tooltip');
  const [showDemoPopover, setShowDemoPopover] = useState(false);

  const [stability, setStability] = useState<StabilitySample>({
    diff: 0,
    stableMs: 0,
    progress: 0,
    shouldScan: false,
    state: 'moving',
  });

  // Hardware capabilities
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchEnabled, setTorchEnabled] = useState(false);
  const [zoomRange, setZoomRange] = useState<{ min: number; max: number; step: number } | null>(
    null
  );
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const trackRef = useRef<MediaStreamTrack | null>(null);

  // Results & Bottom Sheet swipe state
  const [lastRaw, setLastRaw] = useState<ScanRawResult | null>(null);
  const [matches, setMatches] = useState<FuzzyMatchResult[]>([]);
  const [selectedMatchIdx, setSelectedMatchIdx] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetDragY, setSheetDragY] = useState(0);
  const touchStartYRef = useRef<number | null>(null);

  // Initialize LocalTesseractProvider behind OcrProvider interface
  useEffect(() => {
    const provider = new LocalTesseractProvider(gameLang, (status, progress) => {
      if (status.includes('loading')) {
        setOcrStatus(`Loading local OCR (${Math.round(progress * 100)}%)...`);
      } else if (status.includes('recognizing')) {
        setOcrStatus(`Reading tooltip (${Math.round(progress * 100)}%)...`);
      }
    });
    ocrProviderRef.current = provider;

    return () => {
      void provider.terminate();
      ocrProviderRef.current = null;
    };
  }, []);

  // Update OCR language pack dynamically when user changes Console Game Language
  useEffect(() => {
    void ocrProviderRef.current?.setLanguage(gameLang);
  }, [gameLang]);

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
          width: { ideal: 1280 },
          height: { ideal: 720 },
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
          setZoomRange({
            min: caps.zoom.min,
            max: Math.min(caps.zoom.max, 4),
            step: caps.zoom.step ?? 0.1,
          });
          setZoomLevel(caps.zoom.min);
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
    (raw: ScanRawResult) => {
      setLastRaw(raw);
      setSelectedMatchIdx(0);
      if (!matcher) return;
      const found = matcher.matchOcrOutput(raw.text, raw.lines);
      setMatches(found);
      if (found.length > 0) {
        setSheetOpen(true);
        setSheetDragY(0);
        setShowDemoPopover(false);
        setOcrStatus(`Matched (${found[0].confidence}% • ${raw.durationMs}ms)`);
      } else {
        setOcrStatus('No item recognized — center the item title');
      }
    },
    [matcher]
  );

  // Crop reticle ROI, apply anti-moiré preprocessing, run local OCR
  const runScanFromVideo = useCallback(async () => {
    const video = videoRef.current;
    const captureCanvas = captureCanvasRef.current;
    const provider = ocrProviderRef.current;
    if (!video || !captureCanvas || !provider || video.readyState < 2 || isScanning) return;

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return;

    setIsScanning(true);
    setOcrStatus('Enhancing tooltip frame...');

    try {
      const roiW = Math.round(vw * 0.8);
      const roiH = Math.round(vh * 0.28);
      const roiX = Math.round((vw - roiW) / 2);
      const roiY = Math.round((vh - roiH) / 2);

      const targetW = Math.min(720, roiW);
      const targetH = Math.round((roiH / roiW) * targetW);
      captureCanvas.width = targetW;
      captureCanvas.height = targetH;

      const ctx = captureCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      ctx.drawImage(video, roiX, roiY, roiW, roiH, 0, 0, targetW, targetH);
      const rawPixels = ctx.getImageData(0, 0, targetW, targetH);
      const processed = preprocessImageDataForOcr(rawPixels);

      const result = await provider.scan(processed);
      processOcrResult(result);
    } catch (err) {
      setOcrStatus(`OCR error: ${(err as Error).message}`);
    } finally {
      setIsScanning(false);
    }
  }, [isScanning, processOcrResult]);

  // Low-frequency stability loop (~4.5 FPS) — Zero-Click!
  useEffect(() => {
    if (cameraState !== 'active' || isPaused || sheetOpen) return;

    const intervalId = window.setInterval(() => {
      if (isScanning) return;
      const video = videoRef.current;
      const sampleCanvas = sampleCanvasRef.current;
      if (!video || !sampleCanvas || video.readyState < 2 || !video.videoWidth) return;

      const sw = 120;
      const sh = 60;
      sampleCanvas.width = sw;
      sampleCanvas.height = sh;
      const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      const roiW = video.videoWidth * 0.8;
      const roiH = video.videoHeight * 0.28;
      const roiX = (video.videoWidth - roiW) / 2;
      const roiY = (video.videoHeight - roiH) / 2;
      ctx.drawImage(video, roiX, roiY, roiW, roiH, 0, 0, sw, sh);

      const frame = ctx.getImageData(0, 0, sw, sh).data;
      const sample = stabilityRef.current.pushFrame(frame, performance.now());
      setStability(sample);

      if (sample.shouldScan) {
        void runScanFromVideo();
      }
    }, 220);

    return () => window.clearInterval(intervalId);
  }, [cameraState, isPaused, isScanning, sheetOpen, runScanFromVideo]);

  // Gallery upload fallback
  const handleGalleryUpload = async (file: File | undefined) => {
    if (!file || !ocrProviderRef.current) return;
    setIsScanning(true);
    setShowDemoPopover(false);
    setOcrStatus('Processing gallery photo...');

    try {
      const bitmap = await createImageBitmap(file);
      const canvas = captureCanvasRef.current ?? document.createElement('canvas');
      const maxW = 900;
      const scale = Math.min(1, maxW / bitmap.width);
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const processed = preprocessImageDataForOcr(
        ctx.getImageData(0, 0, canvas.width, canvas.height)
      );
      const result = await ocrProviderRef.current.scan(processed);
      processOcrResult(result);
    } catch (err) {
      setOcrStatus(`Failed to read image: ${(err as Error).message}`);
    } finally {
      setIsScanning(false);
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

  const handleZoomChange = async (value: number) => {
    setZoomLevel(value);
    const track = trackRef.current;
    if (!track || !zoomRange) return;
    try {
      await track.applyConstraints({
        advanced: [{ zoom: value } as MediaTrackConstraintSet],
      });
    } catch {
      // Ignore unsupported zoom constraint errors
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

  const dismissSheet = () => {
    setSheetOpen(false);
    setSheetDragY(0);
    stabilityRef.current.unlockForImmediateScan();
    setOcrStatus('Point at an item tooltip');
  };

  // Touch swipe-down handlers for Google Lens-style Bottom Sheet
  const handleSheetTouchStart = (e: React.TouchEvent) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleSheetTouchMove = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null) return;
    const delta = (e.touches[0]?.clientY ?? 0) - touchStartYRef.current;
    if (delta > 0) {
      setSheetDragY(delta);
    }
  };

  const handleSheetTouchEnd = () => {
    if (sheetDragY > 75) {
      dismissSheet();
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
      stabilityRef.current.unlockForImmediateScan();
      setIsPaused(false);
      setOcrStatus('Auto-Scan active');
    } else {
      setIsPaused(true);
      setOcrStatus('Scanner paused');
    }
  };

  const reticleFrameClass = isScanning
    ? 'border-[#E5C682] shadow-[0_0_28px_rgba(200,164,93,0.45)]'
    : stability.state === 'stabilizing'
    ? 'border-emerald-400/90 shadow-[0_0_20px_rgba(52,211,153,0.3)]'
    : isPaused
    ? 'border-white/25'
    : 'border-[#C8A45D]/70';

  const divineRate = economy?.rates.divineInExalted ?? 300;

  return (
    <div
      className="fixed inset-x-0 top-0 z-20 overflow-hidden bg-[#060608] select-none"
      style={{ bottom: 'calc(58px + env(safe-area-inset-bottom, 0px))' }}
    >
      {/* Full-bleed camera feed */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={`h-full w-full object-cover transition-opacity duration-300 ${
          cameraState === 'active' ? 'opacity-100' : 'opacity-15'
        }`}
      />

      {/* Hidden canvases for 4.5 FPS stability check & anti-moiré OCR crop */}
      <canvas ref={sampleCanvasRef} className="hidden" />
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

      {/* Subtle Lens radial vignette */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_32%,rgba(6,6,8,0.68)_100%)]" />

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
                : stability.state === 'stabilizing'
                ? 'bg-emerald-400'
                : 'bg-[#C8A45D]'
            }`}
          />
          <div className="min-w-0">
            <div className="truncate text-[11px] font-semibold text-[#F4E6C3] leading-tight">
              {isScanning ? 'Reading...' : isPaused ? 'Paused' : 'Auto-Scan'}
            </div>
            <div className="truncate text-[10px] text-white/60 leading-tight">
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

      {/* Center Lens Reticle */}
      <div
        className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6"
        style={{ paddingBottom: sheetOpen ? '36%' : '12%' }}
      >
        <div
          className={`relative h-[24%] max-h-[190px] min-h-[120px] w-full max-w-md rounded-2xl border transition-all duration-200 ${reticleFrameClass}`}
        >
          {/* Diegetic PoE 2 gold corner brackets */}
          <span className="absolute -left-0.5 -top-0.5 h-6 w-6 rounded-tl-2xl border-l-[3px] border-t-[3px] border-[#E5C682]" />
          <span className="absolute -right-0.5 -top-0.5 h-6 w-6 rounded-tr-2xl border-r-[3px] border-t-[3px] border-[#E5C682]" />
          <span className="absolute -bottom-0.5 -left-0.5 h-6 w-6 rounded-bl-2xl border-b-[3px] border-l-[3px] border-[#E5C682]" />
          <span className="absolute -bottom-0.5 -right-0.5 h-6 w-6 rounded-br-2xl border-b-[3px] border-r-[3px] border-[#E5C682]" />

          {/* Stability progress line (350ms zero-click trigger) */}
          <div className="absolute inset-x-5 -bottom-3 h-1 overflow-hidden rounded-full bg-white/15">
            <div
              className="h-full bg-gradient-to-r from-[#C8A45D] to-emerald-400 transition-all duration-150"
              style={{
                width: `${Math.round((isScanning ? 1 : stability.progress) * 100)}%`,
              }}
            />
          </div>
        </div>

        {/* Floating whisper hint pill */}
        <div className="mt-6 rounded-full border border-white/10 bg-black/55 px-3.5 py-1 text-[11px] font-medium text-[#E8E2D5]/90 backdrop-blur-md">
          {ocrStatus}
        </div>
      </div>

      {/* Fallback overlay when camera is denied or unavailable */}
      {cameraState !== 'active' && !sheetOpen && (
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

      {/* Floating Demo Popover (zero scroll, dismissed automatically on pick) */}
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

      {/* Bottom Floating Lens Controls (excluded from Bottom Tab Bar which stays docked below) */}
      {!sheetOpen && (
        <div className="absolute inset-x-0 bottom-4 z-30 flex flex-col items-center gap-3 px-4">
          {zoomRange && cameraState === 'active' && (
            <div className="flex w-56 items-center gap-2 rounded-full border border-white/15 bg-black/60 px-3 py-1.5 backdrop-blur-md">
              <ZoomIn className="h-3.5 w-3.5 shrink-0 text-[#C8A45D]" />
              <input
                type="range"
                min={zoomRange.min}
                max={zoomRange.max}
                step={zoomRange.step}
                value={zoomLevel}
                onChange={(e) => void handleZoomChange(Number(e.target.value))}
                className="poe-slider h-1.5 w-full"
                aria-label="Camera Zoom"
              />
              <span className="font-mono text-[10px] text-white/75">{zoomLevel.toFixed(1)}x</span>
            </div>
          )}

          <div className="flex items-center justify-center gap-4">
            {/* Gallery pill */}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex h-11 items-center gap-1.5 rounded-full border border-white/15 bg-black/65 px-4 text-xs font-semibold text-white/90 backdrop-blur-md active:scale-95"
            >
              <ImageUp className="h-4 w-4 text-[#C8A45D]" />
              Gallery
            </button>

            {/* Center Lens Manual Scan Shutter Pill */}
            <button
              type="button"
              disabled={isScanning || cameraState !== 'active'}
              onClick={() => void runScanFromVideo()}
              aria-label="Scan tooltip now"
              className="flex h-15 w-15 items-center justify-center rounded-full border-2 border-[#E5C682] bg-[#C8A45D]/90 text-[#0B0B0D] shadow-[0_0_24px_rgba(200,164,93,0.45)] transition active:scale-90 disabled:opacity-45"
            >
              <ScanLine className={`h-6 w-6 ${isScanning ? 'animate-pulse' : ''}`} />
            </button>

            {/* Test / Demo pill */}
            <button
              type="button"
              onClick={() => setShowDemoPopover((v) => !v)}
              className={`flex h-11 items-center gap-1.5 rounded-full border px-4 text-xs font-semibold backdrop-blur-md active:scale-95 ${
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

      {/* Backdrop tap-to-dismiss when Bottom Sheet is open */}
      {sheetOpen && (
        <button
          type="button"
          aria-label="Dismiss result sheet"
          onClick={dismissSheet}
          className="absolute inset-0 z-30 bg-black/40"
        />
      )}

      {/* Google Lens-style Swipeable Bottom Sheet (Zero Page Scroll) */}
      {sheetOpen && activeMatch && (
        <div
          onTouchStart={handleSheetTouchStart}
          onTouchMove={handleSheetTouchMove}
          onTouchEnd={handleSheetTouchEnd}
          style={{ transform: `translateY(${sheetDragY}px)` }}
          className={`poe-tooltip-frame absolute inset-x-0 bottom-0 z-40 mx-auto max-w-2xl rounded-t-3xl border-b-0 px-4 pb-4 pt-2.5 transition-transform duration-150 ${getRarityBorderClass(
            activeMatch.entry.rarity,
            activeMatch.entry.category
          )}`}
        >
          {/* Swipe Handle */}
          <div className="mb-2.5 flex items-center justify-center">
            <div className="h-1 w-10 rounded-full bg-white/25" />
          </div>

          {/* Item Header with Official PoE 2 Icon */}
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
              onClick={dismissSheet}
              aria-label="Close result"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#2A2622] bg-[#0B0B0D]/80 text-[#9E9587] active:scale-95"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Economy Price & 7d Trend Bar */}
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

          {/* Action Buttons */}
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
                  dismissSheet();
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
                  dismissSheet();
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

          {/* Alternative matches if OCR had multiple close candidates */}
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
