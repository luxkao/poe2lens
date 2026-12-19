/**
 * Real-time Path of Exile 2 Tooltip Border Detector & TV-Optimized Header Preprocessor.
 *
 * Uses fast integral-image horizontal/vertical edge-aligned rectangle detection (<2ms/frame)
 * to hug the exact borders of any PoE 2 tooltip on a TV screen — whether a compact Currency
 * (Scroll of Wisdom), wide Unique (Tangletongue), tall Skill Gem (Lightning Spear), or
 * Passive Notable (Stalk and Leap) — without being fooled by bright game worlds or dark walls.
 */

export type DetectedTooltipHint = 'unique' | 'gem' | 'rare' | 'magic' | 'currency' | 'unknown';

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
 * Exponential moving average smoothing for fluid Lens reticle animation.
 */
export function smoothBox(prev: NormalizedBox, next: NormalizedBox, alpha = 0.28): NormalizedBox {
  return {
    x: prev.x + (next.x - prev.x) * alpha,
    y: prev.y + (next.y - prev.y) * alpha,
    w: prev.w + (next.w - prev.w) * alpha,
    h: prev.h + (next.h - prev.h) * alpha,
  };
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

  // 2D prefix sums for O(1) edge & luminance averages along any line segment
  const stride = width + 1;
  const gxColSum = new Float32Array(stride * (height + 1)); // column prefix sums of gx
  const gyRowSum = new Float32Array(stride * (height + 1)); // row prefix sums of gy

  for (let y = 0; y < height; y++) {
    const rOff = y * width;
    const pOff = (y + 1) * stride;
    const prevOff = y * stride;
    let gyAcc = 0;
    for (let x = 0; x < width; x++) {
      gyAcc += gy[rOff + x];
      gyRowSum[pOff + x + 1] = gyAcc;
      gxColSum[pOff + x + 1] = gxColSum[prevOff + x + 1] + gx[rOff + x];
    }
  }

  // Find candidate vertical border columns (left half and right half) within active middle Y band
  const ySearchTop = Math.round(height * 0.14);
  const ySearchBot = Math.round(height * 0.78);
  const colProfile = new Float32Array(width);
  for (let x = 2; x < width - 2; x++) {
    // 3-pixel horizontal kernel absorbs slight TV tilt/rotation
    let sum = 0;
    for (let dx = -1; dx <= 1; dx++) {
      const cx = x + dx + 1;
      sum += gxColSum[ySearchBot * stride + cx] - gxColSum[ySearchTop * stride + cx];
    }
    colProfile[x] = sum / (3 * (ySearchBot - ySearchTop));
  }

  const minSpacingX = Math.max(5, Math.round(width * 0.04));
  const leftCols = pickLocalPeaks(
    colProfile,
    Math.round(width * 0.06),
    Math.round(width * 0.48),
    10,
    minSpacingX
  );
  const rightCols = pickLocalPeaks(
    colProfile,
    Math.round(width * 0.52),
    Math.round(width * 0.94),
    10,
    minSpacingX
  );

  // Helper: average horizontal edge along row y from x1..x2 (3-row band for slight tilt)
  const hEdgeScore = (y: number, x1: number, x2: number): number => {
    const w = Math.max(1, x2 - x1);
    let best = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const ry = Math.max(1, Math.min(height - 2, y + dy));
      const rowP = (ry + 1) * stride;
      const val = (gyRowSum[rowP + x2 + 1] - gyRowSum[rowP + x1]) / w;
      if (val > best) best = val;
    }
    return best;
  };

  // Helper: average vertical edge along column x from y1..y2 (3-col band for slight tilt)
  const vEdgeScore = (x: number, y1: number, y2: number): number => {
    const h = Math.max(1, y2 - y1);
    let best = 0;
    for (let dx = -1; dx <= 1; dx++) {
      const cx = Math.max(1, Math.min(width - 2, x + dx)) + 1;
      const val = (gxColSum[(y2 + 1) * stride + cx] - gxColSum[y1 * stride + cx]) / h;
      if (val > best) best = val;
    }
    return best;
  };

  const minBoxW = Math.round(width * 0.28);
  const maxBoxW = Math.round(width * 0.88);
  const minBoxH = Math.round(height * 0.08);
  const maxBoxH = Math.round(height * 0.72);
  const minSpacingY = Math.max(4, Math.round(height * 0.032));

  let bestDetected: DetectedTooltip | null = null;
  let bestScore = 0;

  // Evaluate each candidate left/right border pair
  for (const x1 of leftCols) {
    for (const x2 of rightCols) {
      const boxW = x2 - x1;
      if (boxW < minBoxW || boxW > maxBoxW) continue;

      // Center of candidate horizontally should be reasonably centered (avoids right-side inventory/passive panel)
      const cx = (x1 + x2) / 2 / width;
      if (Math.abs(cx - 0.5) > 0.19) continue;

      // Compute horizontal edge profile specifically between x1 and x2
      const rowProfile = new Float32Array(height);
      for (let y = Math.round(height * 0.08); y < Math.round(height * 0.82); y++) {
        rowProfile[y] = hEdgeScore(y, x1, x2);
      }

      const topRows = pickLocalPeaks(
        rowProfile,
        Math.round(height * 0.10),
        Math.round(height * 0.52),
        8,
        minSpacingY
      );
      const botRows = pickLocalPeaks(
        rowProfile,
        Math.round(height * 0.22),
        Math.round(height * 0.80),
        8,
        minSpacingY
      );

      for (const rawY1 of topRows) {
        for (const y2 of botRows) {
          // If there is a parallel title-bar top border 2.5..8.5% above rawY1 (common on Currency/Notable/Unique),
          // extend y1 upward so the title bar is ALWAYS inside the box!
          let y1 = rawY1;
          const minBarH = Math.max(4, Math.round(height * 0.025));
          const maxBarH = Math.round(height * 0.085);
          let bestAboveY = -1;
          let bestAboveEdge = 0;
          for (let ay = Math.max(Math.round(height * 0.08), rawY1 - maxBarH); ay <= rawY1 - minBarH; ay++) {
            if (rowProfile[ay] >= 8 && rowProfile[ay] > bestAboveEdge) {
              // Check that the strip [ay..rawY1] is a dark title bar (not bright cave)
              let barSum = 0;
              let barN = 0;
              for (let by = ay + 1; by < rawY1; by++) {
                const off = by * width;
                for (let bx = x1 + 3; bx <= x2 - 3; bx += 2) {
                  barSum += lum[off + bx];
                  barN++;
                }
              }
              if (barN > 8 && barSum / barN < 152) {
                bestAboveEdge = rowProfile[ay];
                bestAboveY = ay;
              }
            }
          }
          if (bestAboveY !== -1) {
            y1 = bestAboveY;
          }

          const boxH = y2 - y1;
          if (boxH < minBoxH || boxH > maxBoxH) continue;

          const cy = (y1 + y2) / 2 / height;
          if (cy < 0.20 || cy > 0.72) continue;

          const topE = rowProfile[y1];
          const botE = rowProfile[y2];
          const leftE = vEdgeScore(x1, y1, y2);
          const rightE = vEdgeScore(x2, y1, y2);

          if (topE < 6 || leftE < 5 || rightE < 5) continue;

          // Ensure BOTH left & right vertical borders actually exist in the top half of the box
          // (prevents false merges with the TV top bezel above open game scenery!)
          const midY = Math.round((y1 + y2) / 2);
          if (vEdgeScore(x1, y1, midY) < 4 || vEdgeScore(x2, y1, midY) < 4) continue;

          // Tight title header band (1-2 title lines at top of tooltip)
          const headerH = Math.max(
            Math.round(height * 0.048),
            Math.min(Math.round(boxH * 0.38), Math.round(height * 0.072))
          );
          const hy1 = Math.min(height - 1, y1 + 1);
          const hy2 = Math.min(y2 - 1, y1 + headerH);
          if (hy2 <= hy1 + 2) continue;

          let hLumSum = 0;
          let hPix = 0;
          let brightStrokePix = 0;
          let uniqueOrange = 0;
          let gemCyan = 0;
          let rareYellow = 0;
          let magicBlue = 0;

          for (let y = hy1; y <= hy2; y++) {
            const off = y * width;
            for (let x = x1 + 2; x <= x2 - 2; x++) {
              hLumSum += lum[off + x];
              hPix++;
            }
          }
          if (hPix < 20) continue;
          const headerMean = hLumSum / hPix;
          if (headerMean > 152) continue;

          // Physical TV-bezel rejection: a real PoE 2 tooltip sits OVER a brighter or comparable game screen,
          // whereas a TV top bezel transitions from dark room wall ABOVE into bright game scenery BELOW!
          if (y1 >= 4) {
            let aboveSum = 0;
            let aboveN = 0;
            for (let ay = Math.max(0, y1 - 5); ay < y1 - 1; ay++) {
              const off = ay * width;
              for (let x = x1 + 3; x <= x2 - 3; x += 2) {
                aboveSum += lum[off + x];
                aboveN++;
              }
            }
            if (aboveN > 8) {
              const aboveMean = aboveSum / aboveN;
              // Reject if the area above y1 is significantly darker than inside (dark wall -> bright TV screen)
              if (aboveMean < headerMean - 10) continue;
            }
          }

          const strokeThresh = Math.min(220, headerMean + 34);
          for (let y = hy1; y <= hy2; y++) {
            const off = y * width;
            for (let x = x1 + 2; x <= x2 - 2; x++) {
              const p = off + x;
              const idx = p * 4;
              const r = rgba[idx];
              const g = rgba[idx + 1];
              const b = rgba[idx + 2];

              if (maxCh[p] >= strokeThresh) brightStrokePix++;
              if (r > 125 && r > g * 1.22 && r > b * 1.52) uniqueOrange++;
              else if (g > 115 && b > 115 && g + b > r * 1.8) gemCyan++;
              else if (r > 150 && g > 140 && b < 110) rareYellow++;
              else if (b > 140 && b > r * 1.35) magicBlue++;
            }
          }

          const strokeRatio = brightStrokePix / hPix;
          if (strokeRatio < 0.02 || strokeRatio > 0.48) continue;

          const normBorder =
            (Math.min(35, topE) / 35) * 0.28 +
            (Math.min(35, botE) / 35) * 0.16 +
            (Math.min(35, leftE) / 35) * 0.24 +
            (Math.min(35, rightE) / 35) * 0.24;

          const textScore = Math.min(1, strokeRatio / 0.10);
          const darkBonus = headerMean < 115 ? 1 : 0.72;
          const centerBonus = Math.max(0, 1 - Math.hypot((cx - 0.5) * 2.4, (cy - 0.44) * 0.9));
          const heightCoverage = Math.min(1, boxH / (height * 0.24));
          const accentBonus =
            uniqueOrange > hPix * 0.015 || gemCyan > hPix * 0.015 ? 0.07 : 0;

          const score =
            normBorder * 0.42 +
            textScore * 0.16 +
            darkBonus * 0.08 +
            centerBonus * 0.20 +
            heightCoverage * 0.14 +
            accentBonus;

          if (score > bestScore && score >= 0.48) {
            bestScore = score;

            let rarityHint: DetectedTooltipHint = 'currency';
            const accentMin = Math.max(5, hPix * 0.014);
            if (uniqueOrange >= accentMin) rarityHint = 'unique';
            else if (gemCyan >= accentMin) rarityHint = 'gem';
            else if (rareYellow >= accentMin) rarityHint = 'rare';
            else if (magicBlue >= accentMin) rarityHint = 'magic';

            // Gentle horizontal trim for decorative jewels / socket circles without clipping title letters
            const trimLeftFrac = rarityHint === 'gem' ? 0.075 : 0.055;
            const trimRightFrac = rarityHint === 'gem' ? 0.16 : 0.055;
            const hx = x1 + Math.round(boxW * trimLeftFrac);
            const hw = Math.max(16, boxW - Math.round(boxW * (trimLeftFrac + trimRightFrac)));
            const topPad = Math.max(1, Math.round(height * 0.008));
            const ocrHeaderY = Math.max(0, y1 - topPad);
            const ocrHeaderH =
              rarityHint === 'unique'
                ? Math.round(height * 0.072)
                : rarityHint === 'gem'
                ? Math.round(height * 0.06)
                : Math.round(height * 0.064);

            bestDetected = {
              box: {
                x: x1 / width,
                y: y1 / height,
                w: boxW / width,
                h: boxH / height,
              },
              headerBox: {
                x: hx / width,
                y: ocrHeaderY / height,
                w: hw / width,
                h: Math.min(boxH + topPad, ocrHeaderH) / height,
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

  const pad = 20;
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
