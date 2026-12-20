/**
 * Real-time Path of Exile 2 Tooltip Border Detector & TV-Optimized Header Preprocessor.
 *
 * Uses fast integral-image horizontal/vertical edge-aligned rectangle detection (~2ms/frame)
 * with:
 * - Full-width physical TV-bezel discrimination (never rejects dark inventory/stash backgrounds)
 * - Box-width-proportional ornate header band extension (handles 1-line & 2-line close-up Uniques)
 * - Zero-Clip Top Guard (nudges headerBox upward if bright title strokes touch top 2 rows,
 *   and flags `topClipped` so auto-lock waits until the full title is cleanly framed)
 * - Temporal IoU hysteresis + Tap-to-Anchor focus bias (eliminates bistable border flicker)
 * - Deadzone + velocity-adaptive smoothing and strict per-edge stability checks
 * - 3x3 box-averaged motion patch (immune to nearest-neighbor text-stroke aliasing)
 */

export type DetectedTooltipHint =
  | 'unique'
  | 'gem'
  | 'quest'
  | 'rare'
  | 'magic'
  | 'currency'
  | 'unknown';

export interface NormalizedBox {
  x: number; // 0..1 relative to visible viewport
  y: number; // 0..1 relative to visible viewport
  w: number; // 0..1
  h: number; // 0..1
}

export interface DetectedTooltip {
  /** Full detected tooltip box in normalized viewport coords (0..1) */
  box: NormalizedBox;
  /** Top header strip where item name / base live (normalized viewport coords 0..1) */
  headerBox: NormalizedBox;
  /** Confidence 0..1 */
  confidence: number;
  /** Visual rarity accent detected from header text/border colors */
  rarityHint: DetectedTooltipHint;
  /** Estimated top-border tilt in radians (clamped ±0.14 rad) for GPU crop deskew */
  tiltRad?: number;
  /** True when bright text strokes still touch the top edge of headerBox (auto-lock waits!) */
  topClipped?: boolean;
  /** Mean edge sharpness inside headerBox (for sharpest-frame ring buffer selection) */
  sharpness?: number;
}

export interface DetectTooltipOptions {
  /** Previous smoothed box for temporal IoU hysteresis (+0.07 bonus when IoU >= 0.70) */
  prevBox?: NormalizedBox | null;
  /** Optional tap-to-anchor point in normalized viewport coords (0..1) */
  focusPoint?: { x: number; y: number } | null;
}

export interface VideoViewportRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * Computes the exact sub-rectangle of the raw <video> frame currently visible inside
 * an object-cover container, accounting for optional CSS digital zoom (>= 1).
 */
export function computeVisibleVideoWindow(
  videoW: number,
  videoH: number,
  viewW: number,
  viewH: number,
  digitalZoom = 1
): VideoViewportRect {
  if (videoW <= 0 || videoH <= 0 || viewW <= 0 || viewH <= 0) {
    return { sx: 0, sy: 0, sw: videoW, sh: videoH };
  }

  const videoAspect = videoW / videoH;
  const viewAspect = viewW / viewH;

  let baseW = videoW;
  let baseH = videoH;

  if (videoAspect > viewAspect) {
    baseH = videoH;
    baseW = videoH * viewAspect;
  } else {
    baseW = videoW;
    baseH = videoW / viewAspect;
  }

  const zoom = Math.max(1, digitalZoom);
  const sw = baseW / zoom;
  const sh = baseH / zoom;
  const sx = (videoW - sw) / 2;
  const sy = (videoH - sh) / 2;

  return { sx, sy, sw, sh };
}

/**
 * Maximum normalized delta across center & dimensions between two bounding boxes.
 */
export function boxJumpDistance(a: NormalizedBox, b: NormalizedBox): number {
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const bx = b.x + b.w / 2;
  const by = b.y + b.h / 2;
  return Math.max(
    Math.hypot(ax - bx, ay - by),
    Math.abs(a.w - b.w),
    Math.abs(a.h - b.h)
  );
}

/**
 * Intersection-over-Union (0..1) between two normalized boxes.
 */
export function boxIoU(a: NormalizedBox, b: NormalizedBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Deadzone + velocity-adaptive exponential smoothing:
 * - Edges moving < 0.009 (micro-quantization jitter) hold completely steady
 * - Smooth hand motion uses calm alpha (0.18..0.52) proportional to velocity
 * - Only hard-snaps on confirmed large jump (`allowInstantSnap === true`)
 */
export function smoothBoxAdaptive(
  prev: NormalizedBox,
  next: NormalizedBox,
  allowInstantSnap = false
): NormalizedBox {
  const jump = boxJumpDistance(prev, next);
  if (allowInstantSnap && jump > 0.16) {
    return next;
  }

  const prevRight = prev.x + prev.w;
  const prevBottom = prev.y + prev.h;
  const nextRight = next.x + next.w;
  const nextBottom = next.y + next.h;

  const maxEdgeDelta = Math.max(
    Math.abs(next.x - prev.x),
    Math.abs(next.y - prev.y),
    Math.abs(nextRight - prevRight),
    Math.abs(nextBottom - prevBottom)
  );

  // Deadzone kills 1px quantization hunting on the 144px detection grid
  if (maxEdgeDelta < 0.009) {
    return prev;
  }

  // Velocity-adaptive EMA: calm when steady, responsive when panning
  const alpha = Math.min(0.52, Math.max(0.18, maxEdgeDelta * 4.2));
  const lerpEdge = (p: number, n: number) =>
    Math.abs(n - p) < 0.007 ? p : p + (n - p) * alpha;

  const x1 = lerpEdge(prev.x, next.x);
  const y1 = lerpEdge(prev.y, next.y);
  const x2 = lerpEdge(prevRight, nextRight);
  const y2 = lerpEdge(prevBottom, nextBottom);

  return {
    x: x1,
    y: y1,
    w: Math.max(0.05, x2 - x1),
    h: Math.max(0.05, y2 - y1),
  };
}

/**
 * Backward-compatible EMA smoothing helper.
 */
export function smoothBox(prev: NormalizedBox, next: NormalizedBox, alpha = 0.45): NormalizedBox {
  if (boxJumpDistance(prev, next) > 0.16) {
    return next;
  }
  return {
    x: prev.x + (next.x - prev.x) * alpha,
    y: prev.y + (next.y - prev.y) * alpha,
    w: prev.w + (next.w - prev.w) * alpha,
    h: prev.h + (next.h - prev.h) * alpha,
  };
}

/**
 * Strict per-edge stability check against a FROZEN anchor box:
 * Ensures the top title border (`y1`) and horizontal edges (`x1`, `x2`) have NOT shifted
 * before zero-click auto-lock fires!
 */
export function areBoxesEdgeStable(
  anchor: NormalizedBox,
  current: NormalizedBox,
  limits = { top: 0.015, side: 0.024, bottom: 0.038 }
): boolean {
  const dyTop = Math.abs(current.y - anchor.y);
  const dxLeft = Math.abs(current.x - anchor.x);
  const dxRight = Math.abs(current.x + current.w - (anchor.x + anchor.w));
  const dyBottom = Math.abs(current.y + current.h - (anchor.y + anchor.h));
  return (
    dyTop <= limits.top &&
    dxLeft <= limits.side &&
    dxRight <= limits.side &&
    dyBottom <= limits.bottom
  );
}

/**
 * Backward-compatible center/size stability helper.
 */
export function areBoxesStable(
  a: NormalizedBox,
  b: NormalizedBox,
  maxCenterDelta = 0.042,
  maxSizeDelta = 0.07
): boolean {
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const bx = b.x + b.w / 2;
  const by = b.y + b.h / 2;
  const centerDelta = Math.hypot(ax - bx, ay - by);
  const wDelta = Math.abs(a.w - b.w);
  const hDelta = Math.abs(a.h - b.h);
  return centerDelta <= maxCenterDelta && wDelta <= maxSizeDelta && hDelta <= maxSizeDelta;
}

/**
 * 3x3 box-averaged luminance patch inside a normalized header box.
 * Eliminates nearest-neighbor text-stroke aliasing so steady hand hold isn't misread as motion!
 */
export function sampleHeaderPatch3x3(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  box: NormalizedBox
): Uint8Array {
  const cols = 14;
  const rows = 5;
  const out = new Uint8Array(cols * rows);
  const x0 = Math.max(1, Math.min(width - 2, Math.round(box.x * width)));
  const y0 = Math.max(1, Math.min(height - 2, Math.round(box.y * height)));
  const bw = Math.max(1, Math.round(box.w * width));
  const bh = Math.max(1, Math.round(box.h * height));

  let k = 0;
  for (let r = 0; r < rows; r++) {
    const py = Math.max(1, Math.min(height - 2, y0 + Math.floor(((r + 0.5) * bh) / rows)));
    for (let c = 0; c < cols; c++) {
      const px = Math.max(1, Math.min(width - 2, x0 + Math.floor(((c + 0.5) * bw) / cols)));
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const rowOff = (py + dy) * width;
        for (let dx = -1; dx <= 1; dx++) {
          const idx = (rowOff + px + dx) * 4;
          sum += rgba[idx] * 0.299 + rgba[idx + 1] * 0.587 + rgba[idx + 2] * 0.114;
        }
      }
      out[k++] = Math.round(sum / 9);
    }
  }
  return out;
}

export function patchMeanDiff(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 255;
  let sum = 0;
  for (let i = 0; i < len; i++) sum += Math.abs(a[i] - b[i]);
  return sum / len;
}

function pickLocalPeaks(
  profile: Float32Array,
  start: number,
  end: number,
  maxCount: number,
  minSpacing: number
): number[] {
  const candidates: Array<{ idx: number; val: number }> = [];
  for (let i = Math.max(1, start); i < Math.min(profile.length - 1, end); i++) {
    const v = profile[i];
    if (v >= profile[i - 1] && v >= profile[i + 1] && v > 0) {
      candidates.push({ idx: i, val: v });
    }
  }
  candidates.sort((a, b) => b.val - a.val);

  const selected: number[] = [];
  for (const c of candidates) {
    if (selected.every((s) => Math.abs(s - c.idx) >= minSpacing)) {
      selected.push(c.idx);
      if (selected.length >= maxCount) break;
    }
  }
  return selected;
}

/**
 * Edge-aligned + header-band-anchored PoE 2 tooltip detector tuned for console TVs.
 * Runs in ~2ms on a 144px-wide portrait detection buffer.
 */
export function detectTooltipInFrame(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options?: DetectTooltipOptions
): DetectedTooltip | null {
  if (width < 40 || height < 40 || rgba.length < width * height * 4) return null;

  const prevBox = options?.prevBox ?? null;
  const focusPoint = options?.focusPoint ?? null;

  const n = width * height;
  const lum = new Float32Array(n);
  const maxCh = new Float32Array(n);

  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    lum[p] = r * 0.299 + g * 0.587 + b * 0.114;
    maxCh[p] = r > g ? (r > b ? r : b) : g > b ? g : b;
  }

  // Clamped vertical-edge (gx) and horizontal-edge (gy) maps
  const gx = new Float32Array(n);
  const gy = new Float32Array(n);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const dx = Math.abs(lum[row + x + 1] - lum[row + x - 1]);
      const dy = Math.abs(lum[(y + 1) * width + x] - lum[(y - 1) * width + x]);
      gx[row + x] = dx > 11 ? Math.min(80, dx) : 0;
      gy[row + x] = dy > 11 ? Math.min(80, dy) : 0;
    }
  }

  // 2D prefix sums for O(1) edge & luminance averages
  const stride = width + 1;
  const gxColSum = new Float32Array(stride * (height + 1));
  const gyRowSum = new Float32Array(stride * (height + 1));
  const lumSum = new Float32Array(stride * (height + 1));
  const rowDarkFraction = new Float32Array(height);

  for (let y = 0; y < height; y++) {
    const rOff = y * width;
    const pOff = (y + 1) * stride;
    const prevOff = y * stride;
    let gyAcc = 0;
    let lumRowAcc = 0;
    let darkPix = 0;
    for (let x = 0; x < width; x++) {
      const lv = lum[rOff + x];
      if (lv < 28) darkPix++;
      gyAcc += gy[rOff + x];
      lumRowAcc += lv;
      gyRowSum[pOff + x + 1] = gyAcc;
      gxColSum[pOff + x + 1] = gxColSum[prevOff + x + 1] + gx[rOff + x];
      lumSum[pOff + x + 1] = lumSum[prevOff + x + 1] + lumRowAcc;
    }
    rowDarkFraction[y] = darkPix / width;
  }

  const rectMeanLum = (x1: number, y1: number, x2: number, y2: number): number => {
    const cx1 = Math.max(0, Math.min(width - 1, x1));
    const cy1 = Math.max(0, Math.min(height - 1, y1));
    const cx2 = Math.max(cx1, Math.min(width - 1, x2));
    const cy2 = Math.max(cy1, Math.min(height - 1, y2));
    const area = (cx2 - cx1 + 1) * (cy2 - cy1 + 1);
    const total =
      lumSum[(cy2 + 1) * stride + (cx2 + 1)] -
      lumSum[cy1 * stride + (cx2 + 1)] -
      lumSum[(cy2 + 1) * stride + cx1] +
      lumSum[cy1 * stride + cx1];
    return total / area;
  };

  // True physical TV-bezel / dark room wall check:
  // ONLY triggers when a pitch-dark uniform band (<28 luma) spans >85% of the FULL frame width!
  // Dark inventory/stash panels next to a tooltip NEVER span 85% pitch-black edge-to-edge.
  const isPhysicalTvBezelAbove = (yTop: number): boolean => {
    if (yTop < 4) return false;
    let darkRows = 0;
    const checkStart = Math.max(0, yTop - 5);
    const checkEnd = yTop - 2;
    const totalRows = Math.max(1, checkEnd - checkStart + 1);
    for (let y = checkStart; y <= checkEnd; y++) {
      if (rowDarkFraction[y] >= 0.85) darkRows++;
    }
    return darkRows / totalRows >= 0.75;
  };

  // Lower top search floor to 2.5% so tooltips near top of TV are never missed!
  const ySearchTop = Math.round(height * 0.025);
  const ySearchBot = Math.round(height * 0.88);
  const colProfile = new Float32Array(width);
  for (let x = 2; x < width - 2; x++) {
    let sum = 0;
    for (let dx = -1; dx <= 1; dx++) {
      const cx = x + dx + 1;
      sum += gxColSum[ySearchBot * stride + cx] - gxColSum[ySearchTop * stride + cx];
    }
    colProfile[x] = sum / (3 * Math.max(1, ySearchBot - ySearchTop));
  }

  const minSpacingX = Math.max(4, Math.round(width * 0.04));
  const leftCols = pickLocalPeaks(
    colProfile,
    Math.round(width * 0.03),
    Math.round(width * 0.48),
    8,
    minSpacingX
  );
  const rightCols = pickLocalPeaks(
    colProfile,
    Math.round(width * 0.52),
    Math.round(width * 0.97),
    8,
    minSpacingX
  );

  const hEdgeScore = (y: number, x1: number, x2: number): number => {
    const xm = (x1 + x2) >> 1;
    const wL = Math.max(1, xm - x1);
    const wR = Math.max(1, x2 - xm);
    let bestL = 0;
    let bestR = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const ry = Math.max(1, Math.min(height - 2, y + dy));
      const rowP = (ry + 1) * stride;
      const valL = (gyRowSum[rowP + xm + 1] - gyRowSum[rowP + x1]) / wL;
      const valR = (gyRowSum[rowP + x2 + 1] - gyRowSum[rowP + xm]) / wR;
      if (valL > bestL) bestL = valL;
      if (valR > bestR) bestR = valR;
    }
    return (bestL + bestR) * 0.5;
  };

  // Tilt-aware top-border finder with 1.15x hysteresis margin so 1px noise never flickers y1!
  const findTiltedTop = (y: number, x1: number, x2: number): { topY: number; tiltRad: number } => {
    const xm = (x1 + x2) >> 1;
    const wL = Math.max(1, xm - x1);
    const wR = Math.max(1, x2 - xm);
    const centerRowP = (Math.max(1, Math.min(height - 2, y)) + 1) * stride;
    const centerL = (gyRowSum[centerRowP + xm + 1] - gyRowSum[centerRowP + x1]) / wL;
    const centerR = (gyRowSum[centerRowP + x2 + 1] - gyRowSum[centerRowP + xm]) / wR;

    let bestL = centerL;
    let bestLy = y;
    let bestR = centerR;
    let bestRy = y;

    for (let dy = -2; dy <= 1; dy++) {
      if (dy === 0) continue;
      const ry = Math.max(1, Math.min(height - 2, y + dy));
      const rowP = (ry + 1) * stride;
      const valL = (gyRowSum[rowP + xm + 1] - gyRowSum[rowP + x1]) / wL;
      const valR = (gyRowSum[rowP + x2 + 1] - gyRowSum[rowP + xm]) / wR;
      if (valL > bestL * 1.15) {
        bestL = valL;
        bestLy = ry;
      }
      if (valR > bestR * 1.15) {
        bestR = valR;
        bestRy = ry;
      }
    }

    const topY = Math.min(bestLy, bestRy);
    const rawTilt = Math.atan2(bestRy - bestLy, Math.max(1, (x2 - x1) * 0.5));
    const tiltRad = Math.max(-0.14, Math.min(0.14, rawTilt));
    return { topY, tiltRad };
  };

  const vEdgeScore = (x: number, y1: number, y2: number): number => {
    const ym = (y1 + y2) >> 1;
    const hT = Math.max(1, ym - y1);
    const hB = Math.max(1, y2 - ym);
    let bestT = 0;
    let bestB = 0;
    for (let dx = -1; dx <= 1; dx++) {
      const cx = Math.max(1, Math.min(width - 2, x + dx)) + 1;
      const valT = (gxColSum[(ym + 1) * stride + cx] - gxColSum[y1 * stride + cx]) / hT;
      const valB = (gxColSum[(y2 + 1) * stride + cx] - gxColSum[ym * stride + cx]) / hB;
      if (valT > bestT) bestT = valT;
      if (valB > bestB) bestB = valB;
    }
    return (bestT + bestB) * 0.5;
  };

  // Sample whether horizontal band [yA..yB] between x1..x2 looks like a PoE 2 ornate title header
  // (contains rarity chroma OR centered bright title text strokes on dark/warm header background)
  const scoreHeaderBand = (
    x1: number,
    x2: number,
    yA: number,
    yB: number
  ): { hasTitleChars: boolean; hasChroma: boolean; strokeRatio: number } => {
    const sy1 = Math.max(0, yA);
    const sy2 = Math.min(height - 1, yB);
    if (sy2 <= sy1) return { hasTitleChars: false, hasChroma: false, strokeRatio: 0 };
    const mean = rectMeanLum(x1 + 2, sy1, x2 - 2, sy2);
    if (mean > 165) return { hasTitleChars: false, hasChroma: false, strokeRatio: 0 };
    const thresh = Math.min(220, mean + 26);

    let pix = 0;
    let bright = 0;
    let chroma = 0;
    for (let y = sy1; y <= sy2; y++) {
      const off = y * width;
      for (let x = x1 + 3; x <= x2 - 3; x += 2) {
        const p = off + x;
        const idx = p * 4;
        const r = rgba[idx];
        const g = rgba[idx + 1];
        const b = rgba[idx + 2];
        pix++;
        if (maxCh[p] >= thresh) bright++;
        const isUniqueWarm = r > 105 && r > g * 1.18 && r > b * 1.42;
        const isRareGold = r > 130 && g > 115 && b < 105;
        const isMagicBlue = b > 125 && b > r * 1.3;
        const isGemCyan = g > 105 && b > 105 && g + b > r * 1.7;
        const isQuestGreen = g > 90 && g > r * 1.25 && g > b * 1.2;
        if (isUniqueWarm || isRareGold || isMagicBlue || isGemCyan || isQuestGreen) chroma++;
      }
    }
    if (pix < 8) return { hasTitleChars: false, hasChroma: false, strokeRatio: 0 };
    const strokeRatio = bright / pix;
    return {
      hasTitleChars: strokeRatio >= 0.025 && strokeRatio <= 0.55,
      hasChroma: chroma / pix >= 0.04,
      strokeRatio,
    };
  };

  // Detect SPARSE text strokes touching the top 2 rows of a header strip (Zero-Clip Top Guard).
  // Differentiates real clipped text letters (sparse bright strokes with horizontal transitions,
  // 0.08 < density <= 0.58 and transitions >= 2) from solid bright outside game scenery
  // (e.g. Act 2 desert sand or bright spells where density approaches 1.0 and transitions ~ 0)!
  const hasClippedTitleTextAtTop = (
    hx1: number,
    hx2: number,
    rowY: number,
    headerEndY: number
  ): boolean => {
    const sy1 = Math.max(0, rowY);
    const sy2 = Math.min(height - 1, Math.min(headerEndY, rowY + 1));
    if (sy2 < sy1 || hx2 <= hx1 + 6) return false;
    const stripMean = rectMeanLum(hx1, sy1, hx2, Math.min(height - 1, headerEndY));
    const thresh = Math.min(225, stripMean + 32);
    let pix = 0;
    let bright = 0;
    let transitions = 0;
    for (let y = sy1; y <= sy2; y++) {
      const off = y * width;
      let prevOn = false;
      for (let x = hx1 + 2; x <= hx2 - 2; x += 2) {
        const on = maxCh[off + x] >= thresh;
        if (pix > 0 && on !== prevOn) transitions++;
        prevOn = on;
        pix++;
        if (on) bright++;
      }
    }
    if (pix < 8) return false;
    const density = bright / pix;
    return density > 0.08 && density <= 0.58 && transitions >= 2;
  };

  const refH = Math.min(height, Math.round(width * 1.45));
  const minBoxW = Math.round(width * 0.28);
  const maxBoxW = Math.round(width * 0.94);
  const minBoxH = Math.round(refH * 0.075);
  const maxBoxH = Math.round(refH * 0.84);
  const minSpacingY = Math.max(4, Math.round(refH * 0.03));

  let bestDetected: DetectedTooltip | null = null;
  let bestScore = 0;

  for (const x1 of leftCols) {
    for (const x2 of rightCols) {
      const boxW = x2 - x1;
      if (boxW < minBoxW || boxW > maxBoxW) continue;

      const cx = (x1 + x2) / 2 / width;
      if (!focusPoint && Math.abs(cx - 0.5) > 0.22) continue;

      const rowProfile = new Float32Array(height);
      const profStart = Math.max(2, Math.round(height * 0.02));
      const profEnd = Math.min(height - 2, Math.round(height * 0.92));
      for (let y = profStart; y < profEnd; y++) {
        rowProfile[y] = hEdgeScore(y, x1, x2);
      }

      const topRows = pickLocalPeaks(
        rowProfile,
        Math.max(2, Math.round(height * 0.025)),
        Math.round(height * 0.58),
        8,
        minSpacingY
      );
      const botRows = pickLocalPeaks(
        rowProfile,
        Math.round(height * 0.16),
        Math.round(height * 0.9),
        8,
        minSpacingY
      );

      // Scale header bar height proportionally to tooltip WIDTH (not screen refH!)
      // Handles compact currency (~12% boxW) AND close-up 2-line Uniques (~28% boxW)!
      const minBarH = Math.max(4, Math.round(boxW * 0.1));
      const maxBarH = Math.max(minBarH + 4, Math.round(boxW * 0.29));

      for (const rawY1 of topRows) {
        // Extend rawY1 upward when rawY1 is actually the title/body divider below the ornate header!
        // Removes the broken `barMean <= belowSampleMean + 20` gate (colored headers ARE brighter than black body!).
        let extendedY1 = rawY1;
        let bestAboveScore = 0;
        const scanFloor = Math.max(2, Math.round(height * 0.02));

        for (
          let ay = Math.max(scanFloor, rawY1 - maxBarH);
          ay <= rawY1 - minBarH;
          ay++
        ) {
          if (isPhysicalTvBezelAbove(ay)) continue;
          const edgeStrength = rowProfile[ay];
          if (edgeStrength < 6.5) continue;

          const leftBarV = vEdgeScore(x1, ay, rawY1);
          const rightBarV = vEdgeScore(x2, ay, rawY1);
          if (Math.max(leftBarV, rightBarV) < 4) continue;

          const band = scoreHeaderBand(x1, x2, ay + 1, rawY1 - 1);
          if (!band.hasTitleChars && !band.hasChroma) continue;

          const candidateAboveScore =
            edgeStrength + (band.hasChroma ? 10 : 0) + (band.hasTitleChars ? 6 : 0);
          if (candidateAboveScore > bestAboveScore) {
            bestAboveScore = candidateAboveScore;
            extendedY1 = ay;
          }
        }

        const y1 = extendedY1;
        const topE = rowProfile[y1];
        if (topE < 5.5) continue;

        for (const y2 of botRows) {
          const boxH = y2 - y1;
          if (boxH < minBoxH || boxH > maxBoxH) continue;

          const cy = (y1 + y2) / 2 / height;
          if (cy < 0.1 || cy > 0.82) continue;

          const leftE = vEdgeScore(x1, y1, y2);
          const rightE = vEdgeScore(x2, y1, y2);
          if (leftE < 4.5 || rightE < 4.5) continue;

          const midY = (y1 + y2) >> 1;
          if (vEdgeScore(x1, y1, midY) < 3.5 || vEdgeScore(x2, y1, midY) < 3.5) continue;

          const { topY: tiltedY1, tiltRad } = findTiltedTop(y1, x1, x2);
          const bezelAbove = isPhysicalTvBezelAbove(tiltedY1);
          // Only hard-reject full-width dark bezel when box itself spans nearly full width;
          // narrower tooltips with colored headers near the top of dark screens survive!
          if (bezelAbove && boxW / width > 0.8) continue;

          const headerH = Math.max(
            Math.round(boxW * 0.13),
            Math.min(Math.round(boxH * 0.45), Math.round(boxW * 0.27))
          );
          const hy1 = Math.min(height - 1, tiltedY1 + 1);
          const hy2 = Math.min(y2 - 1, tiltedY1 + headerH);
          if (hy2 <= hy1 + 2) continue;

          const headerMean = rectMeanLum(x1 + 2, hy1, x2 - 2, hy2);
          if (headerMean > 164) continue;

          const bodyY1 = Math.min(y2 - 1, hy2 + 1);
          const bodyMean = bodyY1 < y2 ? rectMeanLum(x1 + 3, bodyY1, x2 - 3, y2 - 1) : headerMean;

          const botE = rowProfile[y2];
          const normBorder =
            (Math.min(35, topE) / 35) * 0.28 +
            (Math.min(35, botE) / 35) * 0.16 +
            (Math.min(35, leftE) / 35) * 0.24 +
            (Math.min(35, rightE) / 35) * 0.24;

          const bodyDarkBonus = bodyMean < 88 ? 0.08 : 0;
          const darkBonus = headerMean < 128 ? 1 : 0.74;
          const centerBonus = Math.max(0, 1 - Math.hypot((cx - 0.5) * 2.0, (cy - 0.44) * 0.8));
          const heightCoverage = Math.min(1, boxH / (refH * 0.24));

          const candidateNormBox: NormalizedBox = {
            x: x1 / width,
            y: tiltedY1 / height,
            w: boxW / width,
            h: Math.max(1, y2 - tiltedY1) / height,
          };

          // Temporal IoU hysteresis bonus prevents frame-to-frame border oscillation!
          const temporalBonus =
            prevBox && boxIoU(candidateNormBox, prevBox) >= 0.7 ? 0.07 : 0;

          // Tap-to-anchor bonus lets user tap any tooltip on screen to lock onto it immediately
          const focusBonus =
            focusPoint &&
            focusPoint.x >= candidateNormBox.x - 0.04 &&
            focusPoint.x <= candidateNormBox.x + candidateNormBox.w + 0.04 &&
            focusPoint.y >= candidateNormBox.y - 0.04 &&
            focusPoint.y <= candidateNormBox.y + candidateNormBox.h + 0.04
              ? 0.12
              : 0;

          const baseScore =
            normBorder * 0.41 +
            darkBonus * 0.07 +
            centerBonus * 0.17 +
            heightCoverage * 0.13 +
            bodyDarkBonus +
            temporalBonus +
            focusBonus;

          if (baseScore + 0.15 + 0.08 <= bestScore) continue;

          // Sample header pixels for color rarity accent, text stroke density, and sharpness
          let hPix = 0;
          let brightStrokePix = 0;
          let gradSum = 0;
          let uniqueOrange = 0;
          let questGreen = 0;
          let gemCyan = 0;
          let rareYellow = 0;
          let magicBlue = 0;

          const strokeThresh = Math.min(220, headerMean + 28);
          for (let y = hy1; y <= hy2; y++) {
            const off = y * width;
            for (let x = x1 + 2; x <= x2 - 2; x += 2) {
              const p = off + x;
              const idx = p * 4;
              const r = rgba[idx];
              const g = rgba[idx + 1];
              const b = rgba[idx + 2];

              hPix++;
              gradSum += gx[p] + gy[p];
              if (maxCh[p] >= strokeThresh) brightStrokePix++;
              if (r > 115 && r > g * 1.18 && r > b * 1.45) uniqueOrange++;
              else if (g > 95 && g > r * 1.26 && g > b * 1.2) questGreen++;
              else if (g > 110 && b > 110 && g + b > r * 1.75 && b >= g * 0.8) gemCyan++;
              else if (r > 145 && g > 135 && b < 110) rareYellow++;
              else if (b > 135 && b > r * 1.32) magicBlue++;
            }
          }

          if (hPix < 10) continue;
          const strokeRatio = brightStrokePix / hPix;
          if (strokeRatio < 0.018 || strokeRatio > 0.54) continue;

          const hasRarityChroma =
            uniqueOrange > hPix * 0.015 ||
            questGreen > hPix * 0.02 ||
            gemCyan > hPix * 0.02 ||
            rareYellow > hPix * 0.02 ||
            magicBlue > hPix * 0.02;
          if (bezelAbove && !hasRarityChroma) continue;

          const textScore = Math.min(1, strokeRatio / 0.1);
          const accentBonus =
            uniqueOrange > hPix * 0.015 ||
            questGreen > hPix * 0.02 ||
            gemCyan > hPix * 0.02
              ? 0.08
              : 0;

          const score = baseScore + textScore * 0.15 + accentBonus;

          if (score > bestScore && score >= 0.52) {
            bestScore = score;

            let rarityHint: DetectedTooltipHint = 'currency';
            const accentMin = Math.max(3, hPix * 0.014);
            if (uniqueOrange >= accentMin && uniqueOrange >= questGreen) rarityHint = 'unique';
            else if (questGreen >= Math.max(4, hPix * 0.022)) rarityHint = 'quest';
            else if (gemCyan >= Math.max(4, hPix * 0.02)) rarityHint = 'gem';
            else if (rareYellow >= accentMin) rarityHint = 'rare';
            else if (magicBlue >= accentMin) rarityHint = 'magic';

            const trimLeftFrac = rarityHint === 'gem' ? 0.07 : 0.045;
            const trimRightFrac = rarityHint === 'gem' ? 0.15 : 0.045;
            const hx = x1 + Math.round(boxW * trimLeftFrac);
            const hw = Math.max(16, boxW - Math.round(boxW * (trimLeftFrac + trimRightFrac)));

            // Generous boxW-proportional top safety margin so ornate headers NEVER clip!
            const topPad = Math.max(2, Math.round(Math.max(height * 0.014, boxW * 0.055)));
            let ocrHeaderY = Math.max(0, tiltedY1 - topPad);
            let ocrHeaderH = Math.round(
              boxW *
                (rarityHint === 'unique' || rarityHint === 'quest'
                  ? 0.3
                  : rarityHint === 'rare' || rarityHint === 'magic'
                  ? 0.27
                  : 0.21)
            );
            ocrHeaderH = Math.max(12, Math.min(height - ocrHeaderY, Math.min(boxH + topPad, ocrHeaderH)));

            // Zero-Clip Top Guard:
            // Check inside the detected top edge (`tiltedY1`) and above (`ocrHeaderY`) ONLY for
            // genuine sparse text strokes (never solid bright background scenery like Act 2 sand!).
            // Abort nudging if the band above is uniformly brighter than the header interior.
            const nudgePx = Math.max(2, Math.round(boxW * 0.045));
            let clipped = hasClippedTitleTextAtTop(
              hx,
              hx + hw,
              ocrHeaderY,
              ocrHeaderY + ocrHeaderH
            );
            let nudges = 0;
            while (clipped && nudges < 2 && ocrHeaderY > 0) {
              const shift = Math.min(ocrHeaderY, nudgePx);
              const aboveBandMean = rectMeanLum(hx, ocrHeaderY - shift, hx + hw, ocrHeaderY);
              if (aboveBandMean > headerMean + 28) {
                // Bright outside game world above tooltip — stop expanding upward!
                clipped = false;
                break;
              }
              ocrHeaderY -= shift;
              ocrHeaderH = Math.min(height - ocrHeaderY, ocrHeaderH + shift);
              nudges++;
              clipped = hasClippedTitleTextAtTop(
                hx,
                hx + hw,
                ocrHeaderY,
                ocrHeaderY + ocrHeaderH
              );
            }
            const topClipped =
              clipped ||
              (ocrHeaderY <= 2 &&
                hasClippedTitleTextAtTop(hx, hx + hw, tiltedY1, ocrHeaderY + ocrHeaderH));

            const visualY1 = Math.max(0, Math.min(ocrHeaderY, tiltedY1 - Math.round(boxW * 0.015)));
            const visualH = Math.min(height - visualY1, y2 - visualY1);

            bestDetected = {
              box: {
                x: x1 / width,
                y: visualY1 / height,
                w: boxW / width,
                h: visualH / height,
              },
              headerBox: {
                x: hx / width,
                y: ocrHeaderY / height,
                w: hw / width,
                h: ocrHeaderH / height,
              },
              confidence: Math.min(0.99, Number(score.toFixed(2))),
              rarityHint,
              tiltRad,
              topClipped,
              sharpness: Number((gradSum / hPix).toFixed(2)),
            };
          }
        }
      }
    }
  }

  return bestDetected;
}

export interface TitleBarAnalysis {
  /** True when the viewfinder window frames crisp high-contrast title text on a dark/colored PoE 2 header */
  hasText: boolean;
  /** Live visual rarity accent sampled from the title bar */
  rarityHint: DetectedTooltipHint;
  /** Mean edge gradient sharpness inside the title bar (for sharpest-frame selection) */
  sharpness: number;
  /** Mean luminance (0..255) inside the bar */
  meanLum: number;
  /** Average horizontal light/dark text-stroke transitions per row */
  transitionsPerRow: number;
}

/**
 * Fast (<0.4ms) analyzer for pixels strictly inside the WYSIWYG Title Scanner Bar.
 * Determines whether the user is currently aiming at a readable PoE 2 item title
 * (rejecting blank walls, dark empty screens, and bright glare) and classifies its
 * visual rarity accent in real time.
 */
export function analyzeTitleBarWindow(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): TitleBarAnalysis {
  if (width < 20 || height < 8 || rgba.length < width * height * 4) {
    return {
      hasText: false,
      rarityHint: 'unknown',
      sharpness: 0,
      meanLum: 0,
      transitionsPerRow: 0,
    };
  }

  const xStart = Math.max(1, Math.floor(width * 0.08));
  const xEnd = Math.min(width - 2, Math.ceil(width * 0.92));
  const yStart = Math.max(1, Math.floor(height * 0.1));
  const yEnd = Math.min(height - 2, Math.ceil(height * 0.9));

  const n = width * height;
  const lum = new Float32Array(n);
  const maxCh = new Float32Array(n);

  let sumLum = 0;
  let pix = 0;
  let uCnt = 0;
  let qCnt = 0;
  let gCnt = 0;
  let rCnt = 0;
  let mCnt = 0;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const p = rowOff + x;
      const i = p * 4;
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      const lv = r * 0.299 + g * 0.587 + b * 0.114;
      lum[p] = lv;
      maxCh[p] = r > g ? (r > b ? r : b) : g > b ? g : b;

      if (x >= xStart && x <= xEnd && y >= yStart && y <= yEnd) {
        sumLum += lv;
        pix++;
        if (r > 110 && r > g * 1.18 && r > b * 1.48) uCnt++;
        else if (g > 90 && g > r * 1.24 && g > b * 1.15) qCnt++;
        else if (g > 110 && b > 105 && g + b > r * 1.65 && b >= g * 0.78) gCnt++;
        else if (r > 150 && g > 135 && b < 105) rCnt++;
        else if (b > 135 && b > r * 1.32) mCnt++;
      }
    }
  }

  if (pix < 24) {
    return {
      hasText: false,
      rarityHint: 'unknown',
      sharpness: 0,
      meanLum: 0,
      transitionsPerRow: 0,
    };
  }

  const meanLum = sumLum / pix;
  const strokeThresh = Math.min(225, meanLum + 26);

  let bright = 0;
  let transitions = 0;
  let gradSum = 0;
  const rowCount = Math.max(1, yEnd - yStart + 1);

  for (let y = yStart; y <= yEnd; y++) {
    const rowOff = y * width;
    let prevOn = false;
    for (let x = xStart; x <= xEnd; x++) {
      const p = rowOff + x;
      const on = maxCh[p] >= strokeThresh;
      if (x > xStart && on !== prevOn) transitions++;
      prevOn = on;
      if (on) bright++;
      const gx = Math.abs(lum[p + 1] - lum[p - 1]);
      const gy = Math.abs(lum[p + width] - lum[p - width]);
      gradSum += gx + gy;
    }
  }

  const strokeRatio = bright / pix;
  const transitionsPerRow = transitions / rowCount;
  const sharpness = gradSum / pix;

  // Classify rarity color accent (only when not overwhelmingly neutral gray/white)
  let rarityHint: DetectedTooltipHint = 'currency';
  const cMin = Math.max(8, pix * 0.02);
  if (uCnt >= cMin && uCnt >= qCnt) rarityHint = 'unique';
  else if (qCnt >= Math.max(10, pix * 0.035)) rarityHint = 'quest';
  else if (gCnt >= Math.max(10, pix * 0.025)) rarityHint = 'gem';
  else if (rCnt >= cMin) rarityHint = 'rare';
  else if (mCnt >= cMin) rarityHint = 'magic';

  // Genuine PoE 2 title text sits on a dark/colored banner (meanLum 12..145) with crisp ink strokes
  const hasText =
    meanLum >= 12 &&
    meanLum <= 145 &&
    strokeRatio >= 0.025 &&
    strokeRatio <= 0.52 &&
    transitionsPerRow >= 4.2 &&
    sharpness >= 12;

  return {
    hasText,
    rarityHint: hasText ? rarityHint : 'unknown',
    sharpness: Number(sharpness.toFixed(2)),
    meanLum: Number(meanLum.toFixed(1)),
    transitionsPerRow: Number(transitionsPerRow.toFixed(2)),
  };
}

/**
 * TV-optimized PoE 2 tooltip title-bar preprocessor (9/9 proven on real couch TV footage):
 * 1) Uses max(R, G, B) + luminance blend with rarity chroma boost (cyan Gems / copper Uniques).
 * 2) Percentile-clamped Otsu threshold (`max(otsu + 16, p74)`) erases ornate brown filigree & dark teal art.
 * 3) Strips solid horizontal border frame rules (>48% row ink density).
 * 4) 4-neighbor BFS connected-component cleaner strips bright edge-touching background blobs
 *    (inventory panels, bright rock terrain above tooltips), Gem icons/socket rings, and TV moiré dust.
 * 5) Adds a clean 16px pure-white margin around crisp black letters (ideal for Tesseract LSTM).
 */
export function preprocessTooltipHeaderForOcr(
  source: ImageData,
  rarityHint: DetectedTooltipHint = 'unknown'
): ImageData {
  const { width, height, data } = source;
  const pixelCount = width * height;
  const scoreBuf = new Float32Array(pixelCount);
  const hist = new Uint32Array(256);

  let minV = 255;
  let maxV = 0;

  for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const maxRgb = r > g ? (r > b ? r : b) : g > b ? g : b;
    const luma = r * 0.299 + g * 0.587 + b * 0.114;
    let s = maxRgb * 0.65 + luma * 0.35;
    if (rarityHint === 'gem' && g > 95 && b > 95 && g + b > r * 1.55) {
      s = Math.min(255, s + 38);
    } else if (rarityHint === 'unique' && r > 155 && r > g * 1.15 && r > b * 1.5) {
      s = Math.min(255, s + 22);
    }
    scoreBuf[p] = s;
    if (s < minV) minV = s;
    if (s > maxV) maxV = s;
  }

  const range = Math.max(1, maxV - minV);
  const stretched = new Uint8Array(pixelCount);
  for (let p = 0; p < pixelCount; p++) {
    const s = Math.max(0, Math.min(255, Math.round(((scoreBuf[p] - minV) * 255) / range)));
    stretched[p] = s;
    hist[s]++;
  }

  // Otsu threshold
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxVariance = -1;
  let otsuThresh = 140;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = pixelCount - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const variance = wB * wF * (mB - mF) * (mB - mF);
    if (variance > maxVariance) {
      maxVariance = variance;
      otsuThresh = t;
    }
  }

  // Percentile floor: inside a PoE 2 title banner, ~74% of pixels are dark background/filigree
  let acc = 0;
  let p74 = 145;
  for (let t = 0; t < 256; t++) {
    acc += hist[t];
    if (acc >= pixelCount * 0.74) {
      p74 = t;
      break;
    }
  }

  const cutoff = Math.min(225, Math.max(110, Math.max(otsuThresh + 16, p74)));
  const softBand = 18;

  const inkBuf = new Uint8Array(pixelCount);
  for (let p = 0; p < pixelCount; p++) {
    const s = stretched[p];
    if (s >= cutoff + softBand) {
      inkBuf[p] = 0;
    } else if (s <= cutoff - softBand) {
      inkBuf[p] = 255;
    } else {
      const t = (s - (cutoff - softBand)) / (softBand * 2);
      inkBuf[p] = Math.round((1 - t) * 255);
    }
  }

  // Strip solid horizontal frame border rules (>48% dark ink across width)
  for (let y = 0; y < height; y++) {
    const off = y * width;
    let dark = 0;
    for (let x = 0; x < width; x++) {
      if (inkBuf[off + x] < 140) dark++;
    }
    if (dark > width * 0.48) {
      for (let x = 0; x < width; x++) inkBuf[off + x] = 255;
    }
  }

  // BFS connected-component cleaner: removes bright background/terrain blobs touching crop edges,
  // huge non-letter artifacts, Gem icons/sockets, and 1-4px moiré dust while keeping letters razor sharp!
  const visited = new Uint8Array(pixelCount);
  const queue = new Int32Array(pixelCount);
  const compPixels: number[] = [];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (visited[start] || inkBuf[start] >= 160) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      compPixels.length = 0;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let touchesEdge = false;

      while (head < tail) {
        const cur = queue[head++];
        compPixels.push(cur);
        const cy = (cur / width) | 0;
        const cx = cur - cy * width;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (cx <= 1 || cx >= width - 2 || cy <= 1 || cy >= height - 2) touchesEdge = true;

        if (cx > 0) {
          const nb = cur - 1;
          if (!visited[nb] && inkBuf[nb] < 160) {
            visited[nb] = 1;
            queue[tail++] = nb;
          }
        }
        if (cx + 1 < width) {
          const nb = cur + 1;
          if (!visited[nb] && inkBuf[nb] < 160) {
            visited[nb] = 1;
            queue[tail++] = nb;
          }
        }
        if (cy > 0) {
          const nb = cur - width;
          if (!visited[nb] && inkBuf[nb] < 160) {
            visited[nb] = 1;
            queue[tail++] = nb;
          }
        }
        if (cy + 1 < height) {
          const nb = cur + width;
          if (!visited[nb] && inkBuf[nb] < 160) {
            visited[nb] = 1;
            queue[tail++] = nb;
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const isHugeBlob = bw > width * 0.22 || bh > height * 0.62;
      const isEdgeJunk = touchesEdge && (bw > 20 || bh > 12 || compPixels.length > 90);
      const isGemSocket = rarityHint === 'gem' && minX > width * 0.68 && (bw > 14 || bh > 18);
      const isLeftGemIcon = rarityHint === 'gem' && maxX < width * 0.16 && compPixels.length > 60;
      const isTinyDust = compPixels.length <= 4;

      if (isHugeBlob || isEdgeJunk || isGemSocket || isLeftGemIcon || isTinyDust) {
        for (let k = 0; k < compPixels.length; k++) {
          inkBuf[compPixels[k]] = 255;
        }
      }
    }
  }

  const pad = 16;
  const outW = width + pad * 2;
  const outH = height + pad * 2;
  const out = new Uint8ClampedArray(outW * outH * 4);
  out.fill(255);

  for (let y = 0; y < height; y++) {
    const srcRow = y * width;
    const dstRow = (y + pad) * outW;
    for (let x = 0; x < width; x++) {
      const ink = inkBuf[srcRow + x];
      const dstIdx = (dstRow + x + pad) * 4;
      out[dstIdx] = ink;
      out[dstIdx + 1] = ink;
      out[dstIdx + 2] = ink;
      out[dstIdx + 3] = 255;
    }
  }

  return new ImageData(out, outW, outH);
}
