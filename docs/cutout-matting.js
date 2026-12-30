// Shared cutout matting & refinement module:
// - Option 1: O(N) Guided Filter + Multi-Scale Foreground/Background Estimation & Despill (0 MB)
// - Option 2: Non-destructive live halo/edge/feather adjustment + dual Erase/Restore helpers
// - Option 3: Optional second-pass ViTMatte Small trimap-guided AI matting (50 MiB fp16w ONNX)

export const VITMATTE_MODEL = {
  url: 'https://huggingface.co/botservice-dev/parallax-models/resolve/2bb2db5d5f01d31aaeead1b81bdecc9b46f2a734/vitmatte-small-512-fp16w.onnx',
  sha256: '0869db6a4247bf4d632419e68f7e953c8c2ecc15a38bc53102a311c6f62f4d6e',
  size: 512,
  ortRuntime: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/',
  sizeMiB: 50.0,
};

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

// Separable O(W*H) box filter with clamped edges.
export function boxFilterFloat(src, w, h, r, dst = new Float32Array(w * h)) {
  const rad = Math.max(0, Math.floor(r));
  if (rad === 0) {
    dst.set(src);
    return dst;
  }
  const tmp = new Float32Array(w * h);
  const diam = 2 * rad + 1;

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let dx = -rad; dx <= rad; dx++) {
      const cx = dx < 0 ? 0 : dx >= w ? w - 1 : dx;
      sum += src[row + cx];
    }
    tmp[row] = sum / diam;
    for (let x = 1; x < w; x++) {
      const remX = x - rad - 1;
      const addX = x + rad;
      const rIdx = remX < 0 ? 0 : remX;
      const aIdx = addX >= w ? w - 1 : addX;
      sum += src[row + aIdx] - src[row + rIdx];
      tmp[row + x] = sum / diam;
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let dy = -rad; dy <= rad; dy++) {
      const cy = dy < 0 ? 0 : dy >= h ? h - 1 : dy;
      sum += tmp[cy * w + x];
    }
    dst[x] = sum / diam;
    for (let y = 1; y < h; y++) {
      const remY = y - rad - 1;
      const addY = y + rad;
      const rIdx = remY < 0 ? 0 : remY;
      const aIdx = addY >= h ? h - 1 : addY;
      sum += tmp[aIdx * w + x] - tmp[rIdx * w + x];
      dst[y * w + x] = sum / diam;
    }
  }

  return dst;
}

// Separable O(W*H) monotonic-deque erosion (isMax=false) or dilation (isMax=true).
export function morphSeparable1D(src, w, h, r, isMax = false, dst = new Float32Array(w * h)) {
  const rad = Math.max(0, Math.floor(r));
  if (rad === 0) {
    dst.set(src);
    return dst;
  }
  const tmp = new Float32Array(w * h);
  const maxDim = Math.max(w, h);
  const dequeIdx = new Int32Array(maxDim + 2 * rad + 2);
  const dequeVal = new Float32Array(maxDim + 2 * rad + 2);

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let head = 0;
    let tail = 0;
    const total = w + rad;
    for (let k = -rad; k < total; k++) {
      const cx = k < 0 ? 0 : k >= w ? w - 1 : k;
      const val = src[row + cx];
      while (tail > head && (isMax ? dequeVal[tail - 1] <= val : dequeVal[tail - 1] >= val)) {
        tail--;
      }
      dequeIdx[tail] = k;
      dequeVal[tail] = val;
      tail++;
      const outX = k - rad;
      if (outX >= 0) {
        while (dequeIdx[head] < outX - rad) head++;
        tmp[row + outX] = dequeVal[head];
      }
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let head = 0;
    let tail = 0;
    const total = h + rad;
    for (let k = -rad; k < total; k++) {
      const cy = k < 0 ? 0 : k >= h ? h - 1 : k;
      const val = tmp[cy * w + x];
      while (tail > head && (isMax ? dequeVal[tail - 1] <= val : dequeVal[tail - 1] >= val)) {
        tail--;
      }
      dequeIdx[tail] = k;
      dequeVal[tail] = val;
      tail++;
      const outY = k - rad;
      if (outY >= 0) {
        while (dequeIdx[head] < outY - rad) head++;
        dst[outY * w + x] = dequeVal[head];
      }
    }
  }

  return dst;
}

// 3-channel RGB color-guided filter (He et al. 2013), gated to the edge transition band.
export function guidedFilterAlpha(rgba, alphaFloat, w, h, options = {}) {
  const n = w * h;
  if (!n) return new Float32Array(0);
  const autoRadius = Math.max(4, Math.min(12, Math.round(Math.max(w, h) / 140)));
  const radius = Math.max(1, Math.round(options.radius ?? autoRadius));
  const eps = Number.isFinite(options.eps) ? options.eps : 1e-4;
  const bandRadius = Math.max(2, Math.round(options.bandRadius ?? radius + 4));

  const eroded = morphSeparable1D(alphaFloat, w, h, bandRadius, false);
  const dilated = morphSeparable1D(alphaFloat, w, h, bandRadius, true);

  const I0 = new Float32Array(n);
  const I1 = new Float32Array(n);
  const I2 = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    I0[i] = rgba[o] / 255;
    I1[i] = rgba[o + 1] / 255;
    I2[i] = rgba[o + 2] / 255;
  }

  const mI0 = boxFilterFloat(I0, w, h, radius);
  const mI1 = boxFilterFloat(I1, w, h, radius);
  const mI2 = boxFilterFloat(I2, w, h, radius);
  const mP = boxFilterFloat(alphaFloat, w, h, radius);

  const prod = new Float32Array(n);
  const mul = (a, b) => {
    for (let i = 0; i < n; i++) prod[i] = a[i] * b[i];
    return boxFilterFloat(prod, w, h, radius);
  };

  const mI0p = mul(I0, alphaFloat);
  const mI1p = mul(I1, alphaFloat);
  const mI2p = mul(I2, alphaFloat);

  const mI00 = mul(I0, I0);
  const mI01 = mul(I0, I1);
  const mI02 = mul(I0, I2);
  const mI11 = mul(I1, I1);
  const mI12 = mul(I1, I2);
  const mI22 = mul(I2, I2);

  const a0 = new Float32Array(n);
  const a1 = new Float32Array(n);
  const a2 = new Float32Array(n);
  const bArr = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const mu0 = mI0[i];
    const mu1 = mI1[i];
    const mu2 = mI2[i];
    const mp = mP[i];

    const c0 = mI0p[i] - mu0 * mp;
    const c1 = mI1p[i] - mu1 * mp;
    const c2 = mI2p[i] - mu2 * mp;

    const s00 = mI00[i] - mu0 * mu0 + eps;
    const s01 = mI01[i] - mu0 * mu1;
    const s02 = mI02[i] - mu0 * mu2;
    const s11 = mI11[i] - mu1 * mu1 + eps;
    const s12 = mI12[i] - mu1 * mu2;
    const s22 = mI22[i] - mu2 * mu2 + eps;

    // Analytical inverse of symmetric 3x3 covariance matrix
    const cof00 = s11 * s22 - s12 * s12;
    const cof01 = -(s01 * s22 - s02 * s12);
    const cof02 = s01 * s12 - s02 * s11;
    const cof11 = s00 * s22 - s02 * s02;
    const cof12 = -(s00 * s12 - s01 * s02);
    const cof22 = s00 * s11 - s01 * s01;
    const det = s00 * cof00 + s01 * cof01 + s02 * cof02;

    if (Math.abs(det) > 1e-12) {
      const invDet = 1 / det;
      const k0 = (cof00 * c0 + cof01 * c1 + cof02 * c2) * invDet;
      const k1 = (cof01 * c0 + cof11 * c1 + cof12 * c2) * invDet;
      const k2 = (cof02 * c0 + cof12 * c1 + cof22 * c2) * invDet;
      a0[i] = k0;
      a1[i] = k1;
      a2[i] = k2;
      bArr[i] = mp - (k0 * mu0 + k1 * mu1 + k2 * mu2);
    } else {
      bArr[i] = mp;
    }
  }

  const ma0 = boxFilterFloat(a0, w, h, radius);
  const ma1 = boxFilterFloat(a1, w, h, radius);
  const ma2 = boxFilterFloat(a2, w, h, radius);
  const mb = boxFilterFloat(bArr, w, h, radius);

  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // Only refine inside the transition band; keep definite interior and background exact.
    if (eroded[i] >= 0.99 || dilated[i] <= 0.01) {
      out[i] = alphaFloat[i];
    } else {
      out[i] = clamp01(ma0[i] * I0[i] + ma1[i] * I1[i] + ma2[i] * I2[i] + mb[i]);
    }
  }
  return out;
}

// Fractional morphological choke/expand (-3..+3 px) + 2-pass separable box feather (0..4 px).
export function shiftAndFeatherAlpha(alphaFloat, w, h, { edgeShift = 0, feather = 0 } = {}) {
  const n = w * h;
  let cur = new Float32Array(alphaFloat);
  const shift = Math.max(-3, Math.min(3, Number(edgeShift) || 0));
  if (Math.abs(shift) > 1e-4) {
    const isMax = shift > 0;
    const absS = Math.abs(shift);
    const r0 = Math.floor(absS);
    const r1 = Math.ceil(absS);
    const frac = absS - r0;
    const m0 = r0 > 0 ? morphSeparable1D(cur, w, h, r0, isMax) : cur;
    if (r1 !== r0 && frac > 1e-4) {
      const m1 = morphSeparable1D(cur, w, h, r1, isMax);
      const next = new Float32Array(n);
      const inv = 1 - frac;
      for (let i = 0; i < n; i++) next[i] = m0[i] * inv + m1[i] * frac;
      cur = next;
    } else {
      cur = m0;
    }
  }

  const f = Math.max(0, Math.min(4, Number(feather) || 0));
  if (f > 1e-4) {
    const r0 = Math.floor(f);
    const r1 = Math.ceil(f);
    const frac = f - r0;
    const blur2 = rad => {
      if (rad <= 0) return cur;
      const p1 = boxFilterFloat(cur, w, h, rad);
      return boxFilterFloat(p1, w, h, rad);
    };
    const b0 = blur2(r0);
    if (r1 !== r0 && frac > 1e-4) {
      const b1 = blur2(r1);
      const next = new Float32Array(n);
      const inv = 1 - frac;
      for (let i = 0; i < n; i++) next[i] = b0[i] * inv + b1[i] * frac;
      cur = next;
    } else {
      cur = b0;
    }
  }

  return cur;
}

function estimateColorField(srcRgba, weights, w, h, radii) {
  const n = w * h;
  const wR = new Float32Array(n);
  const wG = new Float32Array(n);
  const wB = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const wt = weights[i];
    const o = i * 4;
    wR[i] = srcRgba[o] * wt;
    wG[i] = srcRgba[o + 1] * wt;
    wB[i] = srcRgba[o + 2] * wt;
  }

  const outR = new Float32Array(n);
  const outG = new Float32Array(n);
  const outB = new Float32Array(n);
  const filled = new Uint8Array(n);

  const tmpW = new Float32Array(n);
  const tmpR = new Float32Array(n);
  const tmpG = new Float32Array(n);
  const tmpB = new Float32Array(n);

  for (const r of radii) {
    boxFilterFloat(weights, w, h, r, tmpW);
    boxFilterFloat(wR, w, h, r, tmpR);
    boxFilterFloat(wG, w, h, r, tmpG);
    boxFilterFloat(wB, w, h, r, tmpB);
    for (let i = 0; i < n; i++) {
      if (filled[i]) continue;
      if (tmpW[i] > 1e-3) {
        const inv = 1 / tmpW[i];
        outR[i] = tmpR[i] * inv;
        outG[i] = tmpG[i] * inv;
        outB[i] = tmpB[i] * inv;
        filled[i] = 1;
      }
    }
  }

  // Final fallback to original pixels where no neighbor had enough confidence.
  for (let i = 0; i < n; i++) {
    if (!filled[i]) {
      const o = i * 4;
      outR[i] = srcRgba[o];
      outG[i] = srcRgba[o + 1];
      outB[i] = srcRgba[o + 2];
    }
  }

  return { r: outR, g: outG, b: outB, filled };
}

// Multi-scale foreground/background color estimation + color-spill suppression
// (handles dense bokeh halos & dark hair fringes with no +-65 cap).
export function decontaminateCutoutRgba(srcRgba, alphaFloat, w, h, { despill = 0.85 } = {}) {
  const n = w * h;
  const out = new Uint8ClampedArray(srcRgba);
  const outAlpha = new Float32Array(n);
  const strength = clamp01(Number.isFinite(despill) ? despill : 0.85);

  if (strength <= 1e-4) {
    for (let i = 0; i < n; i++) {
      let a = clamp01(alphaFloat[i]);
      if (a < 0.025) a = 0;
      else if (a > 0.995) a = 1;
      outAlpha[i] = a;
      out[i * 4 + 3] = Math.round(a * 255);
    }
    return { rgba: out, alpha: outAlpha };
  }

  const wF = new Float32Array(n);
  const wB = new Float32Array(n);
  const solidCore = new Float32Array(n);
  const fgPresence = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const a = clamp01(alphaFloat[i]);
    const a2 = a * a;
    wF[i] = a2 * a2;
    const inv = 1 - a;
    const inv2 = inv * inv;
    wB[i] = inv2 * inv2;
    solidCore[i] = a >= 0.96 ? 1 : 0;
    fgPresence[i] = a > 0.04 ? 1 : 0;
  }

  const erodedSolid = morphSeparable1D(solidCore, w, h, 3, false);
  const dilatedFg = morphSeparable1D(fgPresence, w, h, 4, true);
  const fgCore = morphSeparable1D(solidCore, w, h, 1, false);

  for (let i = 0; i < n; i++) {
    // Strongly prefer clean interior pixels (1 px inside solidCore) so halo fringes do not pollute F.
    if (fgCore[i] >= 0.5) wF[i] = 1;
    else wF[i] *= 0.005;
  }

  const F = estimateColorField(srcRgba, wF, w, h, [4, 12, 32]);
  const B = estimateColorField(srcRgba, wB, w, h, [4, 12, 32]);

  for (let i = 0; i < n; i++) {
    let a = clamp01(alphaFloat[i]);
    const o = i * 4;

    if (a < 0.025) {
      outAlpha[i] = 0;
      out[o + 3] = 0;
      continue;
    }

    const nearEdge = erodedSolid[i] < 0.5 && dilatedFg[i] > 0.5;
    if (a > 0.995 && !nearEdge) {
      outAlpha[i] = 1;
      out[o + 3] = 255;
      continue;
    }

    const cR = srcRgba[o];
    const cG = srcRgba[o + 1];
    const cB = srcRgba[o + 2];
    const fR = F.r[i], fG = F.g[i], fB = F.b[i];
    const bR = B.r[i], bG = B.g[i], bB = B.b[i];

    // Direction from clean foreground to local background (for chroma despill).
    const dR = bR - fR;
    const dG = bG - fG;
    const dB = bB - fB;
    const dLenSq = dR * dR + dG * dG + dB * dB;

    let resR = cR, resG = cG, resB = cB;

    if (a < 0.985) {
      // Exact linear matting equation: C = a*F + (1-a)*B  =>  F_est = (C - (1-a)*B) / a
      const safeA = Math.max(a, 0.14);
      const invA = 1 - a;
      let estR = (cR - invA * bR) / safeA;
      let estG = (cG - invA * bG) / safeA;
      let estB = (cB - invA * bB) / safeA;

      // Blend softly toward local confident foreground when alpha is very low to avoid amplification noise.
      const fgTrust = clamp01((a - 0.1) / 0.35);
      estR = fR * (1 - fgTrust) + estR * fgTrust;
      estG = fG * (1 - fgTrust) + estG * fgTrust;
      estB = fB * (1 - fgTrust) + estB * fgTrust;

      // Weight unmixing stronger in mid-alpha fringe, smoothly tapering to 0 near solid 0.985.
      const edgeMix = strength * clamp01((0.985 - a) / 0.12);
      resR = cR + (estR - cR) * edgeMix;
      resG = cG + (estG - cG) * edgeMix;
      resB = cB + (estB - cB) * edgeMix;
    }

    // Spill suppression even on high-alpha edge pixels (fixes green glow on dense dark hair).
    if (nearEdge && dLenSq > 225) {
      const proj = ((resR - fR) * dR + (resG - fG) * dG + (resB - fB) * dB) / dLenSq;
      if (proj > 0.02) {
        // Stronger removal for semi-transparent edge; still cleans dense fringe up to alpha=1.
        const fringeFactor = a < 0.9 ? 1.0 : 0.72;
        const remove = Math.min(proj, 1.25) * strength * fringeFactor;
        resR -= remove * dR;
        resG -= remove * dG;
        resB -= remove * dB;
      }
    }

    // Also suppress residual pure green/background excess along the dominant chroma axis when background is distinctly colored.
    if (nearEdge && dLenSq > 900) {
      const bChroma = bG - (bR + bB) * 0.5;
      const fChroma = fG - (fR + fB) * 0.5;
      if (bChroma - fChroma > 18) {
        // Green-dominant background (foliage/chroma screen): cap green relative to (R+B)/2 near foreground level.
        const curChroma = resG - (resR + resB) * 0.5;
        const allowed = Math.max(fChroma, 0) + (bChroma - Math.max(fChroma, 0)) * (1 - strength);
        if (curChroma > allowed) {
          const excess = curChroma - allowed;
          resG -= excess * strength;
        }
      }
    }

    out[o] = clamp255(resR);
    out[o + 1] = clamp255(resG);
    out[o + 2] = clamp255(resB);

    if (a > 0.995) a = 1;
    outAlpha[i] = a;
    out[o + 3] = Math.round(a * 255);
  }

  return { rgba: out, alpha: outAlpha };
}

export function refineCutoutRgba(srcRgba, alphaInput, w, h, options = {}) {
  const {
    guided = true,
    guidedRadius,
    eps = 1e-4,
    edgeShift = 0,
    feather = 0,
    despill = 0.85,
  } = options;
  const n = w * h;
  let alpha = new Float32Array(n);
  const isFloat = alphaInput instanceof Float32Array;
  for (let i = 0; i < n; i++) {
    alpha[i] = clamp01(isFloat ? alphaInput[i] : alphaInput[i] / 255);
  }
  if (guided) {
    alpha = guidedFilterAlpha(srcRgba, alpha, w, h, { radius: guidedRadius, eps });
  }
  if (Math.abs(Number(edgeShift) || 0) > 1e-4 || (Number(feather) || 0) > 1e-4) {
    alpha = shiftAndFeatherAlpha(alpha, w, h, { edgeShift, feather });
  }
  return decontaminateCutoutRgba(srcRgba, alpha, w, h, { despill });
}

export function samplePriorBilinear(prior, pw, ph, width, height, yStart, rows) {
  const out = new Float32Array(width * rows);
  const isFloat = prior instanceof Float32Array;
  for (let ry = 0; ry < rows; ry++) {
    const gy = yStart + ry;
    const sy = Math.max(0, Math.min(ph - 1, (gy + 0.5) * ph / height - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(ph - 1, y0 + 1);
    const fy = sy - y0;
    const row0 = y0 * pw;
    const row1 = y1 * pw;
    const dstRow = ry * width;
    for (let x = 0; x < width; x++) {
      const sx = Math.max(0, Math.min(pw - 1, (x + 0.5) * pw / width - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(pw - 1, x0 + 1);
      const fx = sx - x0;
      const v00 = prior[row0 + x0];
      const v01 = prior[row0 + x1];
      const v10 = prior[row1 + x0];
      const v11 = prior[row1 + x1];
      const val = (v00 * (1 - fx) + v01 * fx) * (1 - fy) + (v10 * (1 - fx) + v11 * fx) * fy;
      out[dstRow + x] = isFloat ? val : val / 255;
    }
  }
  return out;
}

// Band-by-band overlapping strip refiner for images > 4 MP (low peak RAM on mobile).
export async function refineCutoutBands({
  readBand,
  width,
  height,
  prior,
  priorWidth = width,
  priorHeight = height,
  options = {},
  writeBand,
  onProgress,
  stripH = 256,
}) {
  const guidedRadius = Math.max(1, Math.round(options.guidedRadius ?? Math.max(4, Math.min(12, Math.round(Math.max(width, height) / 140)))));
  const halo = Math.max(40, guidedRadius * 2 + 8);
  const opts = { ...options, guidedRadius };

  for (let top = 0; top < height; top += stripH) {
    const coreRows = Math.min(stripH, height - top);
    const extTop = Math.max(0, top - halo);
    const extBottom = Math.min(height, top + coreRows + halo);
    const extRows = extBottom - extTop;

    const srcRgba = await readBand(extTop, extRows);
    const alphaSlice = samplePriorBilinear(prior, priorWidth, priorHeight, width, height, extTop, extRows);
    const { rgba } = refineCutoutRgba(srcRgba, alphaSlice, width, extRows, opts);

    const offsetRows = top - extTop;
    const startByte = offsetRows * width * 4;
    const endByte = startByte + coreRows * width * 4;
    await writeBand(rgba.subarray(startByte, endByte), coreRows, top);
    if (onProgress) onProgress(Math.round((100 * (top + coreRows)) / height));
  }
}

// Builds a trimap (0.0 = definite bg, 0.5 = unknown hair ring, 1.0 = definite fg) from alpha bytes.
export function buildTrimapFromAlpha(alphaBytes, w, h, { band = 'medium' } = {}) {
  const n = w * h;
  const scale = Math.max(w, h) / 512;
  const presets = {
    fine: [4, 6],
    medium: [8, 12],
    wide: [14, 20],
  };
  const [eBase, dBase] = presets[band] || presets.medium;
  const erodeR = Math.max(2, Math.round(eBase * scale));
  const dilateR = Math.max(3, Math.round(dBase * scale));

  const hardFg = new Float32Array(n);
  const anyFg = new Float32Array(n);
  const isFloat = alphaBytes instanceof Float32Array;
  for (let i = 0; i < n; i++) {
    const a = isFloat ? alphaBytes[i] : alphaBytes[i] / 255;
    hardFg[i] = a >= 0.9 ? 1 : 0;
    anyFg[i] = a >= 0.08 ? 1 : 0;
  }

  const defFg = morphSeparable1D(hardFg, w, h, erodeR, false);
  const outer = morphSeparable1D(anyFg, w, h, dilateR, true);

  const trimap = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (defFg[i] >= 0.5) trimap[i] = 1.0;
    else if (outer[i] >= 0.5) trimap[i] = 0.5;
    else trimap[i] = 0.0;
  }
  return trimap;
}

// Packs [1, 4, tileSize, tileSize] Float32Array for ViTMatte:
// RGB normalized to [-1, 1] (rgb / 127.5 - 1); channel 3 trimap in [0, 1].
export function packVitMatteTensor(rgba, trimap, w, h, tileX, tileY, tileSize = 512) {
  const plane = tileSize * tileSize;
  const tensor = new Float32Array(4 * plane);
  for (let ty = 0; ty < tileSize; ty++) {
    const sy = Math.max(0, Math.min(h - 1, tileY + ty));
    const dstRow = ty * tileSize;
    const srcRow = sy * w;
    for (let tx = 0; tx < tileSize; tx++) {
      const sx = Math.max(0, Math.min(w - 1, tileX + tx));
      const si = srcRow + sx;
      const so = si * 4;
      const di = dstRow + tx;
      tensor[di] = rgba[so] / 127.5 - 1;
      tensor[plane + di] = rgba[so + 1] / 127.5 - 1;
      tensor[2 * plane + di] = rgba[so + 2] / 127.5 - 1;
      tensor[3 * plane + di] = trimap[si];
    }
  }
  return tensor;
}

function tileOrigins(total, tileSize, stride) {
  if (total <= tileSize) return [0];
  const starts = [];
  for (let pos = 0; pos < total - tileSize; pos += stride) starts.push(pos);
  starts.push(total - tileSize);
  return starts;
}

function buildCosineWindow(size, overlap) {
  const win = new Float32Array(size);
  win.fill(1);
  const edge = Math.min(overlap, Math.floor(size / 2));
  for (let i = 0; i < edge; i++) {
    const w = 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / edge);
    win[i] = w;
    win[size - 1 - i] = w;
  }
  return win;
}

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function canvasToBlobPng(canvas) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/png' });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(Error('No se pudo generar el PNG de ViTMatte.'))), 'image/png');
  });
}

// Optional second-pass ViTMatte Small trimap-guided hair matting pipeline.
export async function runVitMattePipeline({
  photoBitmap,
  cutoutBitmap,
  band = 'medium',
  backend = 'wasm',
  loadVerifiedModel,
  report = () => {},
  createBandPng,
  despill = 0.85,
  edgeShift = 0,
  feather = 0,
  ortModule,
  maxWorkSide = 1024,
}) {
  const started = performance.now();
  const fullW = photoBitmap.width;
  const fullH = photoBitmap.height;
  if (fullW * fullH > 64000000 || Math.max(fullW, fullH) > 16384) {
    throw Error('ViTMatte admite hasta 64 MP y 16384 px por lado.');
  }

  const workScale = Math.min(1, maxWorkSide / Math.max(1, fullW, fullH));
  const workW = Math.max(1, Math.round(fullW * workScale));
  const workH = Math.max(1, Math.round(fullH * workScale));

  const workPhotoCanvas = makeCanvas(workW, workH);
  const workPhotoCtx = workPhotoCanvas.getContext('2d', { willReadFrequently: true });
  workPhotoCtx.imageSmoothingQuality = 'high';
  workPhotoCtx.drawImage(photoBitmap, 0, 0, workW, workH);
  const workPhotoRgba = workPhotoCtx.getImageData(0, 0, workW, workH).data;

  const workCutCanvas = makeCanvas(workW, workH);
  const workCutCtx = workCutCanvas.getContext('2d', { willReadFrequently: true });
  workCutCtx.imageSmoothingQuality = 'high';
  workCutCtx.drawImage(cutoutBitmap, 0, 0, workW, workH);
  const workCutRgba = workCutCtx.getImageData(0, 0, workW, workH).data;

  const workAlphaBytes = new Uint8Array(workW * workH);
  for (let i = 0; i < workAlphaBytes.length; i++) {
    workAlphaBytes[i] = workCutRgba[i * 4 + 3];
  }

  const trimap = buildTrimapFromAlpha(workAlphaBytes, workW, workH, { band });

  report('Preparando ViTMatte Small · descarga inicial de ~50 MiB…');
  const ort = ortModule || await import(VITMATTE_MODEL.ortRuntime + (backend === 'webgpu' ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs'));
  if (!ortModule) {
    ort.env.wasm.wasmPaths = VITMATTE_MODEL.ortRuntime;
    ort.env.wasm.numThreads = 1;
  }

  const bytes = await loadVerifiedModel(VITMATTE_MODEL.url, VITMATTE_MODEL.sha256, report);
  report('Iniciando ViTMatte Small en ' + (backend === 'webgpu' ? 'WebGPU' : 'CPU/WASM') + '…');

  let session;
  let activeBackend = backend;
  try {
    session = await ort.InferenceSession.create(bytes, { executionProviders: [backend] });
  } catch (err) {
    if (backend === 'webgpu') {
      activeBackend = 'wasm';
      report('WebGPU no disponible para ViTMatte. Reintentando en CPU/WASM…');
      session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
    } else {
      throw err;
    }
  }

  const tileSize = VITMATTE_MODEL.size;
  const stride = 448;
  const overlap = tileSize - stride;
  const xs = tileOrigins(workW, tileSize, stride);
  const ys = tileOrigins(workH, tileSize, stride);
  const win1d = buildCosineWindow(tileSize, overlap);

  const accAlpha = new Float32Array(workW * workH);
  const accWeight = new Float32Array(workW * workH);
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  let tileCount = 0;

  // Pre-filter tiles containing unknown trimap pixels (0.5).
  const activeTiles = [];
  for (const ty of ys) {
    for (const tx of xs) {
      let hasUnknown = false;
      const maxY = Math.min(workH, ty + tileSize);
      const maxX = Math.min(workW, tx + tileSize);
      for (let y = ty; y < maxY && !hasUnknown; y++) {
        const row = y * workW;
        for (let x = tx; x < maxX; x++) {
          if (trimap[row + x] === 0.5) {
            hasUnknown = true;
            break;
          }
        }
      }
      if (hasUnknown) activeTiles.push([tx, ty]);
    }
  }

  try {
    for (let idx = 0; idx < activeTiles.length; idx++) {
      const [tx, ty] = activeTiles[idx];
      report('ViTMatte afinando cabello · bloque ' + (idx + 1) + ' de ' + activeTiles.length + '…');
      const tensorData = packVitMatteTensor(workPhotoRgba, trimap, workW, workH, tx, ty, tileSize);
      let inputTensor, outputs;
      try {
        inputTensor = new ort.Tensor('float32', tensorData, [1, 4, tileSize, tileSize]);
        outputs = await session.run({ [inputName]: inputTensor }, [outputName]);
        const outTensor = outputs[outputName];
        const pred = outTensor.location === 'cpu' ? outTensor.data : await outTensor.getData();
        if (pred.length !== tileSize * tileSize || !pred.every(Number.isFinite)) {
          throw Error('ViTMatte devolvió una máscara inválida.');
        }

        const copyH = Math.min(tileSize, workH - ty);
        const copyW = Math.min(tileSize, workW - tx);
        for (let py = 0; py < copyH; py++) {
          const wy = win1d[py];
          const srcRow = py * tileSize;
          const dstRow = (ty + py) * workW + tx;
          for (let px = 0; px < copyW; px++) {
            const wgt = wy * win1d[px] + 1e-4;
            const p = clamp01(pred[srcRow + px]);
            accAlpha[dstRow + px] += p * wgt;
            accWeight[dstRow + px] += wgt;
          }
        }
        tileCount++;
      } finally {
        inputTensor?.dispose?.();
        if (outputs) {
          for (const t of Object.values(outputs)) t?.dispose?.();
        }
      }
    }
  } finally {
    await session?.release?.();
  }

  const finalWorkAlpha = new Float32Array(workW * workH);
  const rawMask = new Uint8Array(workW * workH);
  for (let i = 0; i < finalWorkAlpha.length; i++) {
    let a;
    if (trimap[i] === 1.0) a = 1.0;
    else if (trimap[i] === 0.0) a = 0.0;
    else if (accWeight[i] > 0) a = clamp01(accAlpha[i] / accWeight[i]);
    else a = workAlphaBytes[i] / 255;
    finalWorkAlpha[i] = a;
    rawMask[i] = Math.round(a * 255);
  }

  report('Limpiando halo de color en resolución original…');
  let png;
  if (fullW * fullH > 4000000 || Math.max(fullW, fullH) > 4096) {
    if (!createBandPng) throw Error('Falta codificador PNG por bandas.');
    const encoder = createBandPng(fullW, fullH);
    const bandCanvas = makeCanvas(fullW, Math.min(336, fullH));
    const bandCtx = bandCanvas.getContext('2d', { willReadFrequently: true });
    let finished = false;
    try {
      await refineCutoutBands({
        readBand: (top, rows) => {
          if (bandCanvas.height !== rows) bandCanvas.height = rows;
          bandCtx.clearRect(0, 0, fullW, rows);
          bandCtx.drawImage(photoBitmap, 0, top, fullW, rows, 0, 0, fullW, rows);
          return bandCtx.getImageData(0, 0, fullW, rows).data;
        },
        width: fullW,
        height: fullH,
        prior: finalWorkAlpha,
        priorWidth: workW,
        priorHeight: workH,
        options: { guided: true, guidedRadius: 4, eps: 1e-4, edgeShift, feather, despill },
        writeBand: async (pixels, rows) => {
          await encoder.write(pixels, rows);
        },
        onProgress: pct => report('Limpiando halo por franjas · ' + pct + ' %'),
      });
      const res = await encoder.finish();
      finished = true;
      png = res.png;
    } finally {
      if (!finished) await encoder.abort();
      bandCanvas.width = bandCanvas.height = 1;
    }
  } else {
    const outCanvas = makeCanvas(fullW, fullH);
    const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
    outCtx.drawImage(photoBitmap, 0, 0);
    const imgData = outCtx.getImageData(0, 0, fullW, fullH);
    const alphaFull = samplePriorBilinear(finalWorkAlpha, workW, workH, fullW, fullH, 0, fullH);
    const { rgba } = refineCutoutRgba(imgData.data, alphaFull, fullW, fullH, {
      guided: true,
      guidedRadius: 4,
      eps: 1e-4,
      edgeShift,
      feather,
      despill,
    });
    imgData.data.set(rgba);
    outCtx.putImageData(imgData, 0, 0);
    png = await canvasToBlobPng(outCanvas);
    outCanvas.width = outCanvas.height = 1;
  }

  workPhotoCanvas.width = workPhotoCanvas.height = 1;
  workCutCanvas.width = workCutCanvas.height = 1;

  return {
    ok: true,
    png,
    rawMask,
    rawMaskWidth: workW,
    rawMaskHeight: workH,
    elapsedMs: Math.round(performance.now() - started),
    tileCount,
    backend: activeBackend,
  };
}
