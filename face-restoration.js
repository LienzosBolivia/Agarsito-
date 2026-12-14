// AI face restoration module: OpenCV YuNet face detection + GFPGAN v1.4 restoration
// with FFHQ 5-point alignment, YCbCr skin/exposure fidelity transfer, and feathered oval blend.

export const ORT_FACE_RUNTIME = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

export const FACE_MODELS = {
  yunet: {
    url: 'https://huggingface.co/openpixels-app/browser-models/resolve/e618190d21568175ea4d6d73a85dc599c4e36139/face_detection_yunet_2023mar.onnx',
    sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
  },
  gfpgan: {
    url: 'https://huggingface.co/openpixels-app/browser-models/resolve/e618190d21568175ea4d6d73a85dc599c4e36139/gfpgan_1.4_w16.onnx',
    sha256: '008e67bccdcbdb611273f106dca6f88703cd02884b3ac35dbb8b3785c99a2831',
  },
};

// YuNet ONNX export has fixed [1, 3, 640, 640] BGR input dimensions in [0, 255].
export const YUNET_INPUT_SIZE = 640;
export const GFPGAN_SIZE = 512;

// Official FFHQ 512x512 5-point landmark template used by GFPGAN / facexlib.
export const FFHQ_512_TEMPLATE = [
  [192.98138, 239.94708],
  [318.90277, 240.19360],
  [256.63416, 314.01935],
  [201.26117, 371.41043],
  [313.08905, 371.15118],
];

const YUNET_STRIDES = [8, 16, 32];

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function packYunetBgrTensor(rgba, rw, rh, rgbaWidth = rw, inputSize = YUNET_INPUT_SIZE) {
  const plane = inputSize * inputSize;
  const out = new Float32Array(3 * plane);
  const cols = Math.min(rw, inputSize);
  const rows = Math.min(rh, inputSize);
  for (let y = 0; y < rows; y++) {
    const srcRow = y * rgbaWidth;
    const dstRow = y * inputSize;
    for (let x = 0; x < cols; x++) {
      const s = (srcRow + x) * 4;
      const d = dstRow + x;
      out[d] = rgba[s + 2];
      out[plane + d] = rgba[s + 1];
      out[2 * plane + d] = rgba[s];
    }
  }
  return out;
}

export function nmsBoxes(detections, iouThreshold = 0.3, topK = 20) {
  if (!detections.length) return [];
  const sorted = [...detections].sort((a, b) => b.score - a.score);
  const suppressed = new Uint8Array(sorted.length);
  const kept = [];
  for (let i = 0; i < sorted.length; i++) {
    if (suppressed[i]) continue;
    const a = sorted[i];
    kept.push(a);
    if (kept.length >= topK) break;
    const areaA = Math.max(0, a.w) * Math.max(0, a.h);
    for (let j = i + 1; j < sorted.length; j++) {
      if (suppressed[j]) continue;
      const b = sorted[j];
      const ix1 = Math.max(a.x, b.x);
      const iy1 = Math.max(a.y, b.y);
      const ix2 = Math.min(a.x + a.w, b.x + b.w);
      const iy2 = Math.min(a.y + a.h, b.y + b.h);
      const iw = Math.max(0, ix2 - ix1);
      const ih = Math.max(0, iy2 - iy1);
      const inter = iw * ih;
      if (inter <= 0) continue;
      const areaB = Math.max(0, b.w) * Math.max(0, b.h);
      const union = areaA + areaB - inter;
      if (union > 0 && inter / union > iouThreshold) {
        suppressed[j] = 1;
      }
    }
  }
  return kept;
}

export function decodeYunetDetections(
  outputs,
  scale,
  {
    inputSize = YUNET_INPUT_SIZE,
    scoreThreshold = 0.6,
    nmsThreshold = 0.3,
    topK = 20,
    minEyeDist = 6,
  } = {},
) {
  const dataOf = tensor => (tensor && tensor.data !== undefined ? tensor.data : tensor);
  const invScale = 1 / scale;
  const raw = [];
  for (const s of YUNET_STRIDES) {
    const cols = Math.floor(inputSize / s);
    const rows = Math.floor(inputSize / s);
    const cls = dataOf(outputs['cls_' + s]);
    const obj = dataOf(outputs['obj_' + s]);
    const bbox = dataOf(outputs['bbox_' + s]);
    const kps = dataOf(outputs['kps_' + s]);
    if (!cls || !obj || !bbox || !kps) continue;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const cScore = clamp(cls[idx], 0, 1);
        const oScore = clamp(obj[idx], 0, 1);
        const score = Math.sqrt(cScore * oScore);
        if (score < scoreThreshold) continue;
        const bOff = idx * 4;
        const cx = (c + bbox[bOff]) * s;
        const cy = (r + bbox[bOff + 1]) * s;
        const bw = Math.exp(bbox[bOff + 2]) * s;
        const bh = Math.exp(bbox[bOff + 3]) * s;
        const kOff = idx * 10;
        const landmarks = [];
        for (let n = 0; n < 5; n++) {
          landmarks.push([
            (kps[kOff + 2 * n] + c) * s * invScale,
            (kps[kOff + 2 * n + 1] + r) * s * invScale,
          ]);
        }
        raw.push({
          score,
          x: (cx - bw * 0.5) * invScale,
          y: (cy - bh * 0.5) * invScale,
          w: bw * invScale,
          h: bh * invScale,
          landmarks,
        });
      }
    }
  }
  const suppressed = nmsBoxes(raw, nmsThreshold, topK);
  const valid = suppressed.filter(face => {
    if (!(face.w >= 8 && face.h >= 8)) return false;
    if (!face.landmarks.every(([lx, ly]) => Number.isFinite(lx) && Number.isFinite(ly))) return false;
    const eyeDist = Math.hypot(
      face.landmarks[1][0] - face.landmarks[0][0],
      face.landmarks[1][1] - face.landmarks[0][1],
    );
    return eyeDist >= minEyeDist;
  });
  // Restore smaller/background faces first so foreground faces stay clean on overlap.
  valid.sort((a, b) => a.w * a.h - b.w * b.h);
  return valid;
}

export function estimateSimilarityTransform(srcPoints, dstPoints = FFHQ_512_TEMPLATE) {
  const n = srcPoints.length;
  if (!n || n !== dstPoints.length) {
    throw Error('Se requieren conjuntos iguales de puntos para alinear el rostro.');
  }
  let mx = 0;
  let my = 0;
  let mu = 0;
  let mv = 0;
  for (let i = 0; i < n; i++) {
    mx += srcPoints[i][0];
    my += srcPoints[i][1];
    mu += dstPoints[i][0];
    mv += dstPoints[i][1];
  }
  mx /= n;
  my /= n;
  mu /= n;
  mv /= n;
  let varSrc = 0;
  let numA = 0;
  let numB = 0;
  for (let i = 0; i < n; i++) {
    const dx = srcPoints[i][0] - mx;
    const dy = srcPoints[i][1] - my;
    const du = dstPoints[i][0] - mu;
    const dv = dstPoints[i][1] - mv;
    varSrc += dx * dx + dy * dy;
    numA += dx * du + dy * dv;
    numB += dx * dv - dy * du;
  }
  if (varSrc < 1e-6) {
    throw Error('Los puntos de referencia del rostro están colapsados.');
  }
  const a = numA / varSrc;
  const b = numB / varSrc;
  const tx = mu - (a * mx - b * my);
  const ty = mv - (b * mx + a * my);
  return { a, b, tx, ty };
}

export function invertSimilarityTransform(t) {
  const det = t.a * t.a + t.b * t.b;
  if (det < 1e-12) {
    throw Error('La transformación de alineación no es invertible.');
  }
  const a = t.a / det;
  const b = -t.b / det;
  const tx = -(a * t.tx - b * t.ty);
  const ty = -(b * t.tx + a * t.ty);
  return { a, b, tx, ty };
}

export function computeFaceRoi(invTransform, imageWidth, imageHeight, cropSize = GFPGAN_SIZE, margin = 2) {
  const maxC = cropSize - 1;
  const corners = [
    [0, 0],
    [maxC, 0],
    [maxC, maxC],
    [0, maxC],
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [u, v] of corners) {
    const sx = invTransform.a * u - invTransform.b * v + invTransform.tx;
    const sy = invTransform.b * u + invTransform.a * v + invTransform.ty;
    if (sx < minX) minX = sx;
    if (sy < minY) minY = sy;
    if (sx > maxX) maxX = sx;
    if (sy > maxY) maxY = sy;
  }
  const x = Math.max(0, Math.floor(minX) - margin);
  const y = Math.max(0, Math.floor(minY) - margin);
  const right = Math.min(imageWidth, Math.ceil(maxX) + margin + 1);
  const bottom = Math.min(imageHeight, Math.ceil(maxY) + margin + 1);
  const width = right - x;
  const height = bottom - y;
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

export function warpFaceCrop(roiRgba, roiW, roiH, roiX, roiY, invTransform, outSize = GFPGAN_SIZE) {
  const out = new Uint8ClampedArray(outSize * outSize * 4);
  if (roiW <= 0 || roiH <= 0) return out;
  const maxX = roiW - 1;
  const maxY = roiH - 1;
  const { a, b, tx, ty } = invTransform;
  for (let v = 0; v < outSize; v++) {
    const rowX = -b * v + tx - roiX;
    const rowY = a * v + ty - roiY;
    const dstRow = v * outSize;
    for (let u = 0; u < outSize; u++) {
      const sx = clamp(a * u + rowX, 0, maxX);
      const sy = clamp(b * u + rowY, 0, maxY);
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = x0 < maxX ? x0 + 1 : x0;
      const y1 = y0 < maxY ? y0 + 1 : y0;
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const i00 = (y0 * roiW + x0) * 4;
      const i10 = (y0 * roiW + x1) * 4;
      const i01 = (y1 * roiW + x0) * 4;
      const i11 = (y1 * roiW + x1) * 4;
      const d = (dstRow + u) * 4;
      out[d] = Math.round(roiRgba[i00] * w00 + roiRgba[i10] * w10 + roiRgba[i01] * w01 + roiRgba[i11] * w11);
      out[d + 1] = Math.round(roiRgba[i00 + 1] * w00 + roiRgba[i10 + 1] * w10 + roiRgba[i01 + 1] * w01 + roiRgba[i11 + 1] * w11);
      out[d + 2] = Math.round(roiRgba[i00 + 2] * w00 + roiRgba[i10 + 2] * w10 + roiRgba[i01 + 2] * w01 + roiRgba[i11 + 2] * w11);
      out[d + 3] = Math.round(roiRgba[i00 + 3] * w00 + roiRgba[i10 + 3] * w10 + roiRgba[i01 + 3] * w01 + roiRgba[i11 + 3] * w11);
    }
  }
  return out;
}

export function faceCropToTensor(rgba, size = GFPGAN_SIZE) {
  const plane = size * size;
  const tensor = new Float32Array(3 * plane);
  const inv = 1 / 127.5;
  for (let i = 0; i < plane; i++) {
    const p = i * 4;
    tensor[i] = rgba[p] * inv - 1;
    tensor[plane + i] = rgba[p + 1] * inv - 1;
    tensor[2 * plane + i] = rgba[p + 2] * inv - 1;
  }
  return tensor;
}

export function tensorToFaceCrop(tensorData, origRgba, size = GFPGAN_SIZE) {
  const plane = size * size;
  if (!tensorData || tensorData.length !== 3 * plane) {
    throw Error('GFPGAN devolvió dimensiones inesperadas.');
  }
  const out = new Uint8ClampedArray(plane * 4);
  for (let i = 0; i < plane; i++) {
    const r = tensorData[i];
    const g = tensorData[plane + i];
    const b = tensorData[2 * plane + i];
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
      throw Error('GFPGAN devolvió valores no válidos.');
    }
    const p = i * 4;
    out[p] = clamp(Math.round((r + 1) * 127.5), 0, 255);
    out[p + 1] = clamp(Math.round((g + 1) * 127.5), 0, 255);
    out[p + 2] = clamp(Math.round((b + 1) * 127.5), 0, 255);
    out[p + 3] = origRgba ? origRgba[p + 3] : 255;
  }
  return out;
}

export function createFaceBlendMask(size = GFPGAN_SIZE) {
  const mask = new Float32Array(size * size);
  const k = size / 512;
  const cx = 256 * k;
  const cy = 276 * k;
  const rxOuter = 228 * k;
  const ryOuter = 246 * k;
  const innerFrac = 0.68;
  const edgeMargin = Math.max(1, 12 * k);
  const denom = 1 - innerFrac;
  for (let y = 0; y < size; y++) {
    const dy = (y - cy) / ryOuter;
    const rowOff = y * size;
    for (let x = 0; x < size; x++) {
      const dx = (x - cx) / rxOuter;
      const dOut = Math.hypot(dx, dy);
      let oval = 0;
      if (dOut <= innerFrac) oval = 1;
      else if (dOut < 1) oval = 0.5 * (1 + Math.cos(Math.PI * (dOut - innerFrac) / denom));
      const borderDist = Math.min(x, y, size - 1 - x, size - 1 - y);
      const edge = clamp(borderDist / edgeMargin, 0, 1);
      mask[rowOff + x] = oval * edge;
    }
  }
  return mask;
}

function rgbToY(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function rgbToCb(r, g, b) {
  return -0.168736 * r - 0.331264 * g + 0.5 * b + 128;
}

function rgbToCr(r, g, b) {
  return 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
}

export function matchFaceColorYCbCr(origRgba, restoredRgba, mask) {
  const out = new Uint8ClampedArray(restoredRgba);
  const plane = mask.length;
  let count = 0;
  let sumYOrig = 0;
  let sumCbOrig = 0;
  let sumCrOrig = 0;
  let sumYRest = 0;
  let sumCbRest = 0;
  let sumCrRest = 0;

  for (let i = 0; i < plane; i++) {
    const p = i * 4;
    if (!(mask[i] > 0.5 && origRgba[p + 3] > 128)) continue;
    const r0 = origRgba[p];
    const g0 = origRgba[p + 1];
    const b0 = origRgba[p + 2];
    const r1 = restoredRgba[p];
    const g1 = restoredRgba[p + 1];
    const b1 = restoredRgba[p + 2];
    sumYOrig += rgbToY(r0, g0, b0);
    sumCbOrig += rgbToCb(r0, g0, b0);
    sumCrOrig += rgbToCr(r0, g0, b0);
    sumYRest += rgbToY(r1, g1, b1);
    sumCbRest += rgbToCb(r1, g1, b1);
    sumCrRest += rgbToCr(r1, g1, b1);
    count++;
  }
  if (count < 64) return out;

  const meanYOrig = sumYOrig / count;
  const meanCbOrig = sumCbOrig / count;
  const meanCrOrig = sumCrOrig / count;
  const meanYRest = sumYRest / count;
  const meanCbRest = sumCbRest / count;
  const meanCrRest = sumCrRest / count;

  let varCbOrig = 0;
  let varCrOrig = 0;
  let varCbRest = 0;
  let varCrRest = 0;
  for (let i = 0; i < plane; i++) {
    const p = i * 4;
    if (!(mask[i] > 0.5 && origRgba[p + 3] > 128)) continue;
    const dCb0 = rgbToCb(origRgba[p], origRgba[p + 1], origRgba[p + 2]) - meanCbOrig;
    const dCr0 = rgbToCr(origRgba[p], origRgba[p + 1], origRgba[p + 2]) - meanCrOrig;
    const dCb1 = rgbToCb(restoredRgba[p], restoredRgba[p + 1], restoredRgba[p + 2]) - meanCbRest;
    const dCr1 = rgbToCr(restoredRgba[p], restoredRgba[p + 1], restoredRgba[p + 2]) - meanCrRest;
    varCbOrig += dCb0 * dCb0;
    varCrOrig += dCr0 * dCr0;
    varCbRest += dCb1 * dCb1;
    varCrRest += dCr1 * dCr1;
  }

  const stdCbOrig = Math.sqrt(varCbOrig / count);
  const stdCrOrig = Math.sqrt(varCrOrig / count);
  const stdCbRest = Math.sqrt(varCbRest / count);
  const stdCrRest = Math.sqrt(varCrRest / count);

  const dy = meanYOrig - meanYRest;
  const scaleCb = stdCbRest > 1e-3 ? clamp(stdCbOrig / stdCbRest, 0.75, 1.25) : 1;
  const scaleCr = stdCrRest > 1e-3 ? clamp(stdCrOrig / stdCrRest, 0.75, 1.25) : 1;

  for (let i = 0; i < plane; i++) {
    const p = i * 4;
    const r = restoredRgba[p];
    const g = restoredRgba[p + 1];
    const b = restoredRgba[p + 2];
    const y = rgbToY(r, g, b) + dy;
    const cb = (rgbToCb(r, g, b) - meanCbRest) * scaleCb + meanCbOrig - 128;
    const cr = (rgbToCr(r, g, b) - meanCrRest) * scaleCr + meanCrOrig - 128;
    out[p] = clamp(Math.round(y + 1.402 * cr), 0, 255);
    out[p + 1] = clamp(Math.round(y - 0.344136 * cb - 0.714136 * cr), 0, 255);
    out[p + 2] = clamp(Math.round(y + 1.772 * cb), 0, 255);
  }
  return out;
}

export function blendRestoredFaceIntoRoi(
  roiRgba,
  roiW,
  roiH,
  roiX,
  roiY,
  restoredRgba,
  mask,
  forwardTransform,
  cropSize = GFPGAN_SIZE,
) {
  const maxC = cropSize - 1;
  const { a, b, tx, ty } = forwardTransform;
  for (let py = 0; py < roiH; py++) {
    const iy = roiY + py;
    const uRow = -b * iy + tx;
    const vRow = a * iy + ty;
    const rowOff = py * roiW;
    for (let px = 0; px < roiW; px++) {
      const idx = (rowOff + px) * 4;
      if (roiRgba[idx + 3] === 0) continue;
      const ix = roiX + px;
      const u = a * ix + uRow;
      const v = b * ix + vRow;
      if (u < 0 || u > maxC || v < 0 || v > maxC) continue;
      const u0 = Math.floor(u);
      const v0 = Math.floor(v);
      const u1 = u0 < maxC ? u0 + 1 : u0;
      const v1 = v0 < maxC ? v0 + 1 : v0;
      const fu = u - u0;
      const fv = v - v0;
      const w00 = (1 - fu) * (1 - fv);
      const w10 = fu * (1 - fv);
      const w01 = (1 - fu) * fv;
      const w11 = fu * fv;
      const m00 = v0 * cropSize + u0;
      const m10 = v0 * cropSize + u1;
      const m01 = v1 * cropSize + u0;
      const m11 = v1 * cropSize + u1;
      const m = mask[m00] * w00 + mask[m10] * w10 + mask[m01] * w01 + mask[m11] * w11;
      if (m <= 1e-4) continue;
      const p00 = m00 * 4;
      const p10 = m10 * 4;
      const p01 = m01 * 4;
      const p11 = m11 * 4;
      const rr = restoredRgba[p00] * w00 + restoredRgba[p10] * w10 + restoredRgba[p01] * w01 + restoredRgba[p11] * w11;
      const rg = restoredRgba[p00 + 1] * w00 + restoredRgba[p10 + 1] * w10 + restoredRgba[p01 + 1] * w01 + restoredRgba[p11 + 1] * w11;
      const rb = restoredRgba[p00 + 2] * w00 + restoredRgba[p10 + 2] * w10 + restoredRgba[p01 + 2] * w01 + restoredRgba[p11 + 2] * w11;
      roiRgba[idx] = clamp(Math.round(roiRgba[idx] + m * (rr - roiRgba[idx])), 0, 255);
      roiRgba[idx + 1] = clamp(Math.round(roiRgba[idx + 1] + m * (rg - roiRgba[idx + 1])), 0, 255);
      roiRgba[idx + 2] = clamp(Math.round(roiRgba[idx + 2] + m * (rb - roiRgba[idx + 2])), 0, 255);
    }
  }
}

async function readTensorCpuData(tensor) {
  return tensor.location === 'cpu' || tensor.location === undefined ? tensor.data : await tensor.getData();
}

export async function runFaceRestorationPipeline({
  image,
  adapter,
  useCpu,
  loadVerifiedModel,
  report = () => {},
  started = performance.now(),
  ortModule,
  runtimeBase = ORT_FACE_RUNTIME,
  createCanvas = (w, h) => new OffscreenCanvas(w, h),
}) {
  const wantWebGpu = !useCpu && !!adapter;
  const ort = ortModule || (await import(runtimeBase + (wantWebGpu ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs')));
  const configuredThreads =
    typeof self !== 'undefined' && self.crossOriginIsolated
      ? Math.min(4, (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 1)
      : 1;
  if (ort.env?.wasm) {
    ort.env.wasm.wasmPaths = runtimeBase;
    ort.env.wasm.proxy = false;
    ort.env.wasm.simd = true;
    ort.env.wasm.numThreads = configuredThreads;
  }

  async function createWasmSession(modelBytes) {
    const bytes = modelBytes instanceof Uint8Array ? modelBytes : new Uint8Array(modelBytes);
    try {
      return await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
    } catch (error) {
      if (ort.env?.wasm && ort.env.wasm.numThreads > 1) {
        ort.env.wasm.numThreads = 1;
        return await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
      }
      throw error;
    }
  }

  const { width, height } = image;
  let faces = [];
  report('Cargando detector de rostros…');
  const yunetRawBytes = await loadVerifiedModel(
    FACE_MODELS.yunet.url,
    FACE_MODELS.yunet.sha256,
    msg => report('Detector de rostros · ' + msg),
  );

  let yunetSession;
  let yunetInputTensor;
  let yunetOutputs;
  try {
    yunetSession = await createWasmSession(yunetRawBytes);
    const scale = Math.min(YUNET_INPUT_SIZE / width, YUNET_INPUT_SIZE / height);
    const rw = Math.max(1, Math.round(width * scale));
    const rh = Math.max(1, Math.round(height * scale));
    const detCanvas = createCanvas(rw, rh);
    const detCtx = detCanvas.getContext('2d', { willReadFrequently: true });
    detCtx.imageSmoothingQuality = 'high';
    detCtx.drawImage(image, 0, 0, rw, rh);
    const detRgba = detCtx.getImageData(0, 0, rw, rh).data;
    const yunetBgr = packYunetBgrTensor(detRgba, rw, rh, rw, YUNET_INPUT_SIZE);
    const inputName = yunetSession.inputNames?.[0] || 'input';
    yunetInputTensor = new ort.Tensor('float32', yunetBgr, [1, 3, YUNET_INPUT_SIZE, YUNET_INPUT_SIZE]);
    yunetOutputs = await yunetSession.run({ [inputName]: yunetInputTensor });
    const decodedInputs = {};
    for (const [key, tensor] of Object.entries(yunetOutputs)) {
      decodedInputs[key] = await readTensorCpuData(tensor);
    }
    faces = decodeYunetDetections(decodedInputs, scale);
  } finally {
    yunetInputTensor?.dispose?.();
    for (const tensor of Object.values(yunetOutputs || {})) tensor?.dispose?.();
    await yunetSession?.release?.();
  }

  if (!faces.length) {
    throw Error('No se detectó ningún rostro claro en la foto.');
  }

  report('Preparando GFPGAN v1.4 (' + faces.length + (faces.length === 1 ? ' rostro' : ' rostros') + ')…');
  const gfpganRawBytes = await loadVerifiedModel(
    FACE_MODELS.gfpgan.url,
    FACE_MODELS.gfpgan.sha256,
    msg => report('GFPGAN v1.4 · ' + msg),
  );
  const gfpganBytes = gfpganRawBytes instanceof Uint8Array ? gfpganRawBytes : new Uint8Array(gfpganRawBytes);

  let gfpganSession;
  try {
    if (wantWebGpu) {
      try {
        if (ort.env?.webgpu) ort.env.webgpu.adapter = adapter;
        gfpganSession = await ort.InferenceSession.create(gfpganBytes, {
          executionProviders: ['webgpu'],
          extra: { session: { disable_cpu_ep_fallback: '1' } },
        });
      } catch {
        return { cpuFallback: true };
      }
    } else {
      gfpganSession = await createWasmSession(gfpganBytes);
    }

    const outCanvas = createCanvas(width, height);
    const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
    outCtx.drawImage(image, 0, 0, width, height);

    const blendMask = createFaceBlendMask(GFPGAN_SIZE);
    const inputName = gfpganSession.inputNames?.[0] || 'input';
    const outputName = gfpganSession.outputNames?.[0] || 'output';

    for (let i = 0; i < faces.length; i++) {
      report('Restaurando rostro ' + (i + 1) + ' de ' + faces.length + '…');
      const face = faces[i];
      const fwd = estimateSimilarityTransform(face.landmarks, FFHQ_512_TEMPLATE);
      const inv = invertSimilarityTransform(fwd);
      const roi = computeFaceRoi(inv, width, height, GFPGAN_SIZE, 2);
      if (!roi) continue;

      const roiImg = outCtx.getImageData(roi.x, roi.y, roi.width, roi.height);
      const origCrop = warpFaceCrop(roiImg.data, roi.width, roi.height, roi.x, roi.y, inv, GFPGAN_SIZE);
      const tensorInput = faceCropToTensor(origCrop, GFPGAN_SIZE);

      let rawRestored;
      let inputTensor;
      let outputs;
      try {
        inputTensor = new ort.Tensor('float32', tensorInput, [1, 3, GFPGAN_SIZE, GFPGAN_SIZE]);
        outputs = await gfpganSession.run({ [inputName]: inputTensor });
        const outTensor = outputs[outputName] || Object.values(outputs)[0];
        const outData = await readTensorCpuData(outTensor);
        rawRestored = tensorToFaceCrop(outData, origCrop, GFPGAN_SIZE);
      } catch (error) {
        if (wantWebGpu) return { cpuFallback: true };
        throw error;
      } finally {
        inputTensor?.dispose?.();
        for (const tensor of Object.values(outputs || {})) tensor?.dispose?.();
      }

      const colorMatched = matchFaceColorYCbCr(origCrop, rawRestored, blendMask);
      blendRestoredFaceIntoRoi(
        roiImg.data,
        roi.width,
        roi.height,
        roi.x,
        roi.y,
        colorMatched,
        blendMask,
        fwd,
        GFPGAN_SIZE,
      );
      outCtx.putImageData(roiImg, roi.x, roi.y);
      await new Promise(resolve => setTimeout(resolve, 0));
    }

    const png = await outCanvas.convertToBlob({ type: 'image/png' });
    return {
      png,
      nativeFocus: true,
      facesCount: faces.length,
      route: 'GFPGAN v1.4 · ' + (wantWebGpu ? 'WebGPU' : 'CPU/WASM'),
      width,
      height,
      duration: Math.round(performance.now() - started),
    };
  } finally {
    await gfpganSession?.release?.();
  }
}
