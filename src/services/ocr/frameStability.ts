/**
 * Frame stability detector & TV-screen OCR preprocessor for the PoE 2 Diegetic Scanner.
 *
 * Captures frames at low frequency (~4-5 FPS), computes mean grayscale delta inside
 * the reticle region, and signals readiness after ~350ms of continuous stability.
 */

export interface StabilityConfig {
  /** Mean pixel delta (0-255) below which two frames are considered stable. Default: 9.5 */
  diffThreshold?: number;
  /** Minimum delta required to re-arm after a scan completes (prevents re-scanning same static frame). Default: 16 */
  rearmMovementThreshold?: number;
  /** Continuous milliseconds of stability required to fire auto-scan. Default: 350 */
  stableDurationMs?: number;
  /** Minimum cooldown between auto-scans. Default: 1400 */
  cooldownMs?: number;
}

export interface StabilitySample {
  diff: number;
  stableMs: number;
  progress: number; // 0..1
  shouldScan: boolean;
  state: 'waiting_movement' | 'moving' | 'stabilizing' | 'ready';
}

/**
 * Computes mean absolute luminance difference (0..255) between two RGBA buffers of equal length.
 * Samples every 4th pixel for speed on mobile devices.
 */
export function computeFrameDiff(
  prev: Uint8ClampedArray,
  curr: Uint8ClampedArray
): number {
  const len = Math.min(prev.length, curr.length);
  if (len === 0) return 255;

  let totalDiff = 0;
  let samples = 0;
  // Step by 16 bytes (4 RGBA pixels) for fast mobile execution
  for (let i = 0; i < len; i += 16) {
    const lumPrev = prev[i] * 0.299 + prev[i + 1] * 0.587 + prev[i + 2] * 0.114;
    const lumCurr = curr[i] * 0.299 + curr[i + 1] * 0.587 + curr[i + 2] * 0.114;
    totalDiff += Math.abs(lumCurr - lumPrev);
    samples++;
  }

  return samples > 0 ? totalDiff / samples : 255;
}

export class FrameStabilityTracker {
  private readonly diffThreshold: number;
  private readonly rearmMovementThreshold: number;
  private readonly stableDurationMs: number;
  private readonly cooldownMs: number;

  private prevFrame: Uint8ClampedArray | null = null;
  private stableSinceMs: number | null = null;
  private lastScanAtMs = 0;
  private needsMovementBeforeNextScan = false;

  constructor(config: StabilityConfig = {}) {
    this.diffThreshold = config.diffThreshold ?? 9.5;
    this.rearmMovementThreshold = config.rearmMovementThreshold ?? 16;
    this.stableDurationMs = config.stableDurationMs ?? 350;
    this.cooldownMs = config.cooldownMs ?? 1400;
  }

  public reset(): void {
    this.prevFrame = null;
    this.stableSinceMs = null;
    this.needsMovementBeforeNextScan = false;
  }

  public unlockForImmediateScan(): void {
    this.needsMovementBeforeNextScan = false;
    this.stableSinceMs = null;
    this.lastScanAtMs = 0;
  }

  public pushFrame(frameData: Uint8ClampedArray, nowMs: number): StabilitySample {
    if (!this.prevFrame || this.prevFrame.length !== frameData.length) {
      this.prevFrame = new Uint8ClampedArray(frameData);
      this.stableSinceMs = null;
      return {
        diff: 255,
        stableMs: 0,
        progress: 0,
        shouldScan: false,
        state: 'moving',
      };
    }

    const diff = computeFrameDiff(this.prevFrame, frameData);
    this.prevFrame.set(frameData);

    // After a scan fires, wait until camera moves to another item (or user unlocks)
    if (this.needsMovementBeforeNextScan) {
      if (diff >= this.rearmMovementThreshold) {
        this.needsMovementBeforeNextScan = false;
        this.stableSinceMs = null;
        return {
          diff,
          stableMs: 0,
          progress: 0,
          shouldScan: false,
          state: 'moving',
        };
      }
      return {
        diff,
        stableMs: 0,
        progress: 0,
        shouldScan: false,
        state: 'waiting_movement',
      };
    }

    if (diff > this.diffThreshold) {
      this.stableSinceMs = null;
      return {
        diff,
        stableMs: 0,
        progress: 0,
        shouldScan: false,
        state: 'moving',
      };
    }

    if (this.stableSinceMs === null) {
      this.stableSinceMs = nowMs;
    }

    const stableMs = Math.max(0, nowMs - this.stableSinceMs);
    const progress = Math.min(1, stableMs / this.stableDurationMs);
    const cooldownOk = nowMs - this.lastScanAtMs >= this.cooldownMs;

    if (stableMs >= this.stableDurationMs && cooldownOk) {
      this.lastScanAtMs = nowMs;
      this.stableSinceMs = null;
      this.needsMovementBeforeNextScan = true;
      return {
        diff,
        stableMs,
        progress: 1,
        shouldScan: true,
        state: 'ready',
      };
    }

    return {
      diff,
      stableMs,
      progress,
      shouldScan: false,
      state: 'stabilizing',
    };
  }
}

/**
 * Pre-processes a cropped TV tooltip image to mitigate moiré, dark backgrounds, and bloom:
 * 1) Grayscale conversion
 * 2) Percentile contrast stretch
 * 3) Gentle binarization / inversion so dark-bg PoE 2 tooltips become crisp dark text on light bg
 *    (optimal for Tesseract LSTM accuracy).
 */
export function preprocessImageDataForOcr(source: ImageData): ImageData {
  const { width, height, data } = source;
  const pixelCount = width * height;
  const gray = new Uint8Array(pixelCount);

  let minLum = 255;
  let maxLum = 0;
  let sumLum = 0;

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const lum = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
    gray[p] = lum;
    sumLum += lum;
    if (lum < minLum) minLum = lum;
    if (lum > maxLum) maxLum = lum;
  }

  const range = Math.max(1, maxLum - minLum);
  const meanLum = sumLum / Math.max(1, pixelCount);
  // PoE 2 tooltips have dark backgrounds (mean luminance < 125).
  // Inverting to dark ink on white paper significantly boosts Tesseract accuracy.
  const isDarkBackground = meanLum < 130;

  // Threshold positioned slightly above midpoint to cut TV scanline noise
  const threshold = 132;
  const out = new Uint8ClampedArray(data.length);

  for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
    // Contrast stretch to 0..255
    const stretched = ((gray[p] - minLum) * 255) / range;
    // Soft contrast boost + light binarization (preserves anti-aliased glyph edges)
    const boosted = Math.max(0, Math.min(255, (stretched - 128) * 1.65 + 128));
    let val = boosted >= threshold ? 255 : boosted <= threshold - 45 ? 0 : Math.round(boosted);

    if (isDarkBackground) {
      val = 255 - val;
    }

    out[i] = val;
    out[i + 1] = val;
    out[i + 2] = val;
    out[i + 3] = 255;
  }

  return new ImageData(out, width, height);
}
