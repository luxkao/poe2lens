/**
 * Real-time Path of Exile 2 Tooltip Border Detector & TV-Optimized Header Preprocessor.
 *
 * Uses fast integral-image horizontal/vertical edge-aligned rectangle detection (<2ms/frame)
 * to hug the exact borders of any PoE 2 tooltip on a TV screen — whether a compact Currency
 * (Scroll of Wisdom), wide Unique (Tangletongue), tall Skill Gem (Lightning Spear), or
 * Passive Notable (Stalk and Leap) — without being fooled by bright game worlds or dark walls.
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
 * Exponential moving average smoothing for snappy yet jitter-free Lens reticle tracking.
 * Instantly snaps when the tooltip jumps significantly (e.g. moving camera to another item).
 */
export function smoothBox(prev: NormalizedBox, next: NormalizedBox, alpha = 0.62): NormalizedBox {
  if (boxJumpDistance(prev, next) > 0.14) {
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
 * Returns true if two consecutive detected tooltip rectangles represent the same steady tooltip
 * (tolerant of minor hand tremor and TV refresh flicker).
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
 * Edge-aligned rectangle detector tuned for Path of Exile 2 tooltips on console TVs.
 * Runs in ~1.5ms on a 180px-wide frame.
 */
export function detectTooltipInFrame(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): DetectedTooltip | null {
  if (width < 40 || height < 40 || rgba.length < width * height * 4) return null;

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

  // Compute clamped vertical-edge (gx) and horizontal-edge (gy) strength maps
  const gx = new Float32Array(n);
  const gy = new Float32Array(n);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const dx = Math.abs(lum[row + x + 1] - lum[row + x - 1]);
      const dy = Math.abs(lum[(y + 1) * width + x] - lum[(y - 1) * width + x]);
      // Suppress weak texture noise, reward crisp UI border edges
      gx[row + x] = dx > 12 ? Math.min(80, dx) : 0;
      gy[row + x] = dy > 12 ? Math.min(80, dy) : 0;
    }
  }

  // 2D prefix sums for O(1) edge & luminance rectangle averages
  const stride = width + 1;
  const gxColSum = new Float32Array(stride * (height + 1)); // column prefix sums of gx
  const gyRowSum = new Float32Array(stride * (height + 1)); // row prefix sums of gy
  const lumSum = new Float32Array(stride * (height + 1)); // 2D integral image of lum

  for (let y = 0; y < height; y++) {
    const rOff = y * width;
    const pOff = (y + 1) * stride;
    const prevOff = y * stride;
    let gyAcc = 0;
    let lumRowAcc = 0;
    for (let x = 0; x < width; x++) {
      gyAcc += gy[rOff + x];
      lumRowAcc += lum[rOff + x];
      gyRowSum[pOff + x + 1] = gyAcc;
      gxColSum[pOff + x + 1] = gxColSum[prevOff + x + 1] + gx[rOff + x];
      lumSum[pOff + x + 1] = lumSum[prevOff + x + 1] + lumRowAcc;
    }
  }

  // O(1) average luminance in inclusive rectangle [x1..x2, y1..y2]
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

  // Find candidate vertical border columns (left half and right half) within active Y band
  const ySearchTop = Math.round(height * 0.08);
  const ySearchBot = Math.round(height * 0.84);
  const colProfile = new Float32Array(width);
  for (let x = 2; x < width - 2; x++) {
    let sum = 0;
    for (let dx = -1; dx <= 1; dx++) {
      const cx = x + dx + 1;
      sum += gxColSum[ySearchBot * stride + cx] - gxColSum[ySearchTop * stride + cx];
    }
    colProfile[x] = sum / (3 * (ySearchBot - ySearchTop));
  }

  const minSpacingX = Math.max(4, Math.round(width * 0.04));
  const leftCols = pickLocalPeaks(
    colProfile,
    Math.round(width * 0.04),
    Math.round(width * 0.48),
    8,
    minSpacingX
  );
  const rightCols = pickLocalPeaks(
    colProfile,
    Math.round(width * 0.52),
    Math.round(width * 0.96),
    8,
    minSpacingX
  );

  // Tilt-robust O(1) horizontal edge along row y from x1..x2:
  // Evaluates left and right halves independently within y ± 1 so 3-5° tilt stays crisp without blurring peaks!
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

  // Finds the higher (minimum Y) corner of a tilted top border within ±2 rows
  const findTiltedTopY = (y: number, x1: number, x2: number): number => {
    const xm = (x1 + x2) >> 1;
    const wL = Math.max(1, xm - x1);
    const wR = Math.max(1, x2 - xm);
    let bestL = -1;
    let bestLy = y;
    let bestR = -1;
    let bestRy = y;
    for (let dy = -2; dy <= 1; dy++) {
      const ry = Math.max(1, Math.min(height - 2, y + dy));
      const rowP = (ry + 1) * stride;
      const valL = (gyRowSum[rowP + xm + 1] - gyRowSum[rowP + x1]) / wL;
      const valR = (gyRowSum[rowP + x2 + 1] - gyRowSum[rowP + xm]) / wR;
      if (valL > bestL) {
        bestL = valL;
        bestLy = ry;
      }
      if (valR > bestR) {
        bestR = valR;
        bestRy = ry;
      }
    }
    return Math.abs(bestLy - bestRy) >= 1 ? Math.min(bestLy, bestRy) : y;
  };

  // Tilt-robust O(1) vertical edge along column x from y1..y2 (top + bottom halves within x ± 1)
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

  // On tall portrait phone screens (9:20), height can be >2x width.
  // Use refH capped at ~1.45*width for vertical tooltip proportions so title bars & height coverage
  // stay physically proportional to PoE 2 tooltips instead of bloating to swallow TV bezels/streets!
  const refH = Math.min(height, Math.round(width * 1.45));

  const minBoxW = Math.round(width * 0.30);
  const maxBoxW = Math.round(width * 0.92);
  const minBoxH = Math.round(refH * 0.075);
  const maxBoxH = Math.round(refH * 0.80);
  const minSpacingY = Math.max(4, Math.round(refH * 0.032));

  let bestDetected: DetectedTooltip | null = null;
  let bestScore = 0;

  // Evaluate each candidate left/right border pair
  for (const x1 of leftCols) {
    for (const x2 of rightCols) {
      const boxW = x2 - x1;
      if (boxW < minBoxW || boxW > maxBoxW) continue;

      const cx = (x1 + x2) / 2 / width;
      if (Math.abs(cx - 0.5) > 0.18) continue;

      const rowProfile = new Float32Array(height);
      const profStart = Math.round(height * 0.05);
      const profEnd = Math.round(height * 0.90);
      for (let y = profStart; y < profEnd; y++) {
        rowProfile[y] = hEdgeScore(y, x1, x2);
      }

      const topRows = pickLocalPeaks(
        rowProfile,
        Math.round(height * 0.06),
        Math.round(height * 0.56),
        8,
        minSpacingY
      );
      const botRows = pickLocalPeaks(
        rowProfile,
        Math.round(height * 0.18),
        Math.round(height * 0.88),
        8,
        minSpacingY
      );

      for (const rawY1 of topRows) {
        // Extend rawY1 upward if a parallel title-bar top border sits 3..7.5% (of refH) above it
        // AND the strip above is not brighter than the tooltip interior below (avoids pulling in inventory above Shark Fin!)
        let extendedY1 = rawY1;
        const minBarH = Math.max(4, Math.round(refH * 0.03));
        const maxBarH = Math.round(refH * 0.075);
        const belowSampleMean = rectMeanLum(
          x1 + 2,
          rawY1 + 1,
          x2 - 2,
          Math.min(height - 1, rawY1 + Math.round(refH * 0.08))
        );
        let bestAboveEdge = 0;
        for (
          let ay = Math.max(Math.round(height * 0.05), rawY1 - maxBarH);
          ay <= rawY1 - minBarH;
          ay++
        ) {
          if (rowProfile[ay] >= 9 && rowProfile[ay] > bestAboveEdge) {
            const barMean = rectMeanLum(x1 + 2, ay + 1, x2 - 2, rawY1 - 1);
            const leftBarV = vEdgeScore(x1, ay, rawY1);
            const rightBarV = vEdgeScore(x2, ay, rawY1);
            if (
              barMean < 146 &&
              barMean <= belowSampleMean + 20 &&
              Math.max(leftBarV, rightBarV) >= 5 &&
              Math.min(leftBarV, rightBarV) >= 3
            ) {
              bestAboveEdge = rowProfile[ay];
              extendedY1 = ay;
            }
          }
        }

        const y1 = extendedY1;
        const topE = rowProfile[y1];
        if (topE < 6) continue;

        for (const y2 of botRows) {
          const boxH = y2 - y1;
          if (boxH < minBoxH || boxH > maxBoxH) continue;

          const cy = (y1 + y2) / 2 / height;
          if (cy < 0.16 || cy > 0.78) continue;

          const leftE = vEdgeScore(x1, y1, y2);
          const rightE = vEdgeScore(x2, y1, y2);
          if (leftE < 5 || rightE < 5) continue;

          const midY = (y1 + y2) >> 1;
          if (vEdgeScore(x1, y1, midY) < 4 || vEdgeScore(x2, y1, midY) < 4) continue;

          const tiltedY1 = findTiltedTopY(y1, x1, x2);

          const headerH = Math.max(
            Math.round(refH * 0.048),
            Math.min(Math.round(boxH * 0.42), Math.round(refH * 0.08))
          );
          const hy1 = Math.min(height - 1, tiltedY1 + 1);
          const hy2 = Math.min(y2 - 1, tiltedY1 + headerH);
          if (hy2 <= hy1 + 2) continue;

          const headerMean = rectMeanLum(x1 + 2, hy1, x2 - 2, hy2);
          if (headerMean > 158) continue;

          // Physical TV-bezel rejection at ANY Y (on tall 9:20 phones the TV bezel sits around y = 0.24..0.38!):
          // Rejects pitch-dark room wall/bezel above transitioning into brighter TV screen below.
          if (tiltedY1 >= 4) {
            const aboveMean = rectMeanLum(x1 + 3, Math.max(0, tiltedY1 - 5), x2 - 3, tiltedY1 - 2);
            if (aboveMean < 72 && aboveMean < headerMean - 18) continue;
          }

          // O(1) tooltip body darkness (PoE 2 tooltips have dark translucent bodies below their header)
          const bodyY1 = Math.min(y2 - 1, hy2 + 1);
          const bodyMean = bodyY1 < y2 ? rectMeanLum(x1 + 3, bodyY1, x2 - 3, y2 - 1) : headerMean;

          const botE = rowProfile[y2];
          const normBorder =
            (Math.min(35, topE) / 35) * 0.28 +
            (Math.min(35, botE) / 35) * 0.16 +
            (Math.min(35, leftE) / 35) * 0.24 +
            (Math.min(35, rightE) / 35) * 0.24;

          const bodyDarkBonus = bodyMean < 85 ? 0.08 : 0;
          const darkBonus = headerMean < 122 ? 1 : 0.72;
          const centerBonus = Math.max(0, 1 - Math.hypot((cx - 0.5) * 2.2, (cy - 0.44) * 0.85));
          const heightCoverage = Math.min(1, boxH / (refH * 0.24));

          // O(1) branch-and-bound pruning: skip pixel loop if even max textScore + accentBonus can't beat bestScore!
          const baseScore =
            normBorder * 0.41 +
            darkBonus * 0.07 +
            centerBonus * 0.18 +
            heightCoverage * 0.14 +
            bodyDarkBonus;
          if (baseScore + 0.15 + 0.08 <= bestScore) continue;

          // Sample header pixels with step 2 horizontally for ultra-fast color & stroke density
          let hPix = 0;
          let brightStrokePix = 0;
          let uniqueOrange = 0;
          let questGreen = 0;
          let gemCyan = 0;
          let rareYellow = 0;
          let magicBlue = 0;

          const strokeThresh = Math.min(220, headerMean + 30);
          for (let y = hy1; y <= hy2; y++) {
            const off = y * width;
            for (let x = x1 + 2; x <= x2 - 2; x += 2) {
              const p = off + x;
              const idx = p * 4;
              const r = rgba[idx];
              const g = rgba[idx + 1];
              const b = rgba[idx + 2];

              hPix++;
              if (maxCh[p] >= strokeThresh) brightStrokePix++;
              if (r > 120 && r > g * 1.2 && r > b * 1.48) uniqueOrange++;
              else if (g > 95 && g > r * 1.28 && g > b * 1.22) questGreen++;
              else if (g > 112 && b > 112 && g + b > r * 1.78 && b >= g * 0.82) gemCyan++;
              else if (r > 150 && g > 140 && b < 110) rareYellow++;
              else if (b > 140 && b > r * 1.35) magicBlue++;
            }
          }

          if (hPix < 10) continue;
          const strokeRatio = brightStrokePix / hPix;
          if (strokeRatio < 0.018 || strokeRatio > 0.52) continue;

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

            const trimLeftFrac = rarityHint === 'gem' ? 0.075 : 0.055;
            const trimRightFrac = rarityHint === 'gem' ? 0.16 : 0.055;
            const hx = x1 + Math.round(boxW * trimLeftFrac);
            const hw = Math.max(16, boxW - Math.round(boxW * (trimLeftFrac + trimRightFrac)));

            // Tight-enough top margin so background scenery above tilted borders isn't pulled in,
            // while tiltedY1 already shifted up to the higher corner!
            const topPad = Math.max(1, Math.round(refH * 0.009));
            const visualY1 = Math.max(0, tiltedY1 - Math.round(refH * 0.005));
            const visualH = Math.min(height - visualY1, y2 - visualY1);
            const ocrHeaderY = Math.max(0, tiltedY1 - topPad);
            const ocrHeaderH =
              rarityHint === 'unique'
                ? Math.round(refH * 0.088)
                : rarityHint === 'quest'
                ? Math.round(refH * 0.095)
                : rarityHint === 'rare' || rarityHint === 'magic'
                ? Math.round(refH * 0.082)
                : rarityHint === 'gem'
                ? Math.round(refH * 0.068)
                : Math.round(refH * 0.072);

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
                h: Math.min(visualH + topPad, ocrHeaderH) / height,
              },
              confidence: Math.min(0.99, Number(score.toFixed(2))),
              rarityHint,
            };
          }
        }
      }
    }
  }

  return bestDetected;
}

/**
 * TV-optimized PoE 2 tooltip header preprocessor:
 * 1) Uses max(R, G, B) + luminance blend so colored titles (Unique orange, Gem cyan,
 *    Rare yellow, Magic blue) retain crisp contrast against the dark header background.
 * 2) Computes Otsu optimal threshold automatically for the cropped header strip.
 * 3) Soft-thresholds & ALWAYS inverts to black ink on pure white paper (optimal for Tesseract LSTM).
 * 4) Adds a clean white border margin so first/last letters are never clipped.
 */
export function preprocessTooltipHeaderForOcr(source: ImageData): ImageData {
  const { width, height, data } = source;
  const pixelCount = width * height;
  const intensity = new Uint8Array(pixelCount);
  const hist = new Uint32Array(256);

  let minV = 255;
  let maxV = 0;

  for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const maxRgb = r > g ? (r > b ? r : b) : g > b ? g : b;
    const luma = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
    const val = Math.round(maxRgb * 0.72 + luma * 0.28);
    intensity[p] = val;
    if (val < minV) minV = val;
    if (val > maxV) maxV = val;
  }

  const range = Math.max(1, maxV - minV);
  const stretched = new Uint8Array(pixelCount);
  for (let p = 0; p < pixelCount; p++) {
    const s = Math.round(((intensity[p] - minV) * 255) / range);
    stretched[p] = s;
    hist[s]++;
  }

  // Otsu threshold
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxVariance = -1;
  let otsuThresh = 135;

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

  // Slight upward bias cuts dark TV moiré speckles inside the dark tooltip background
  const cutoff = Math.min(220, Math.max(95, Math.round(otsuThresh + 14)));
  const softBand = 22;

  const pad = 12;
  const outW = width + pad * 2;
  const outH = height + pad * 2;
  const out = new Uint8ClampedArray(outW * outH * 4);
  out.fill(255);

  for (let y = 0; y < height; y++) {
    const srcRow = y * width;
    const dstRow = (y + pad) * outW;
    for (let x = 0; x < width; x++) {
      const s = stretched[srcRow + x];
      let ink: number;
      if (s >= cutoff + softBand) {
        ink = 0;
      } else if (s <= cutoff - softBand) {
        ink = 255;
      } else {
        const t = (s - (cutoff - softBand)) / (softBand * 2);
        ink = Math.round((1 - t) * 255);
      }

      const dstIdx = (dstRow + x + pad) * 4;
      out[dstIdx] = ink;
      out[dstIdx + 1] = ink;
      out[dstIdx + 2] = ink;
      out[dstIdx + 3] = 255;
    }
  }

  return new ImageData(out, outW, outH);
}
