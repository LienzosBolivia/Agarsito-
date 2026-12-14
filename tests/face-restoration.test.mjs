import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  YUNET_INPUT_SIZE,
  GFPGAN_SIZE,
  FFHQ_512_TEMPLATE,
  packYunetBgrTensor,
  nmsBoxes,
  decodeYunetDetections,
  estimateSimilarityTransform,
  invertSimilarityTransform,
  computeFaceRoi,
  warpFaceCrop,
  faceCropToTensor,
  tensorToFaceCrop,
  createFaceBlendMask,
  matchFaceColorYCbCr,
  blendRestoredFaceIntoRoi,
  runFaceRestorationPipeline,
} from '../face-restoration.js';

function emptyYunetOutputs(inputSize = YUNET_INPUT_SIZE) {
  const out = {};
  for (const s of [8, 16, 32]) {
    const n = (inputSize / s) * (inputSize / s);
    out['cls_' + s] = { data: new Float32Array(n) };
    out['obj_' + s] = { data: new Float32Array(n) };
    out['bbox_' + s] = { data: new Float32Array(n * 4) };
    out['kps_' + s] = { data: new Float32Array(n * 10) };
  }
  return out;
}

function setYunetCandidate(out, stride, row, col, score, cx, cy, bw, bh, landmarks, inputSize = YUNET_INPUT_SIZE) {
  const cols = inputSize / stride;
  const idx = row * cols + col;
  out['cls_' + stride].data[idx] = score;
  out['obj_' + stride].data[idx] = score;
  out['bbox_' + stride].data[idx * 4] = cx / stride - col;
  out['bbox_' + stride].data[idx * 4 + 1] = cy / stride - row;
  out['bbox_' + stride].data[idx * 4 + 2] = Math.log(bw / stride);
  out['bbox_' + stride].data[idx * 4 + 3] = Math.log(bh / stride);
  for (let n = 0; n < 5; n++) {
    out['kps_' + stride].data[idx * 10 + 2 * n] = landmarks[n][0] / stride - col;
    out['kps_' + stride].data[idx * 10 + 2 * n + 1] = landmarks[n][1] / stride - row;
  }
}

function makeMockCanvasFactory(srcPixels, srcW, srcH) {
  return (w, h) => {
    const data = new Uint8ClampedArray(w * h * 4);
    return {
      width: w,
      height: h,
      getContext() {
        return {
          imageSmoothingQuality: 'high',
          drawImage(_img, _dx, _dy, dw = w, dh = h) {
            for (let y = 0; y < dh; y++) {
              const sy = Math.min(srcH - 1, Math.floor((y * srcH) / dh));
              for (let x = 0; x < dw; x++) {
                const sx = Math.min(srcW - 1, Math.floor((x * srcW) / dw));
                const s = (sy * srcW + sx) * 4;
                const d = (y * w + x) * 4;
                data[d] = srcPixels[s];
                data[d + 1] = srcPixels[s + 1];
                data[d + 2] = srcPixels[s + 2];
                data[d + 3] = srcPixels[s + 3];
              }
            }
          },
          getImageData(rx, ry, rw, rh) {
            const out = new Uint8ClampedArray(rw * rh * 4);
            for (let y = 0; y < rh; y++) {
              const sStart = ((ry + y) * w + rx) * 4;
              out.set(data.subarray(sStart, sStart + rw * 4), y * rw * 4);
            }
            return { data: out, width: rw, height: rh };
          },
          putImageData(imgData, rx, ry) {
            const { data: patch, width: rw, height: rh } = imgData;
            for (let y = 0; y < rh; y++) {
              const dStart = ((ry + y) * w + rx) * 4;
              data.set(patch.subarray(y * rw * 4, (y + 1) * rw * 4), dStart);
            }
          },
        };
      },
      async convertToBlob({ type }) {
        return new Blob([data], { type: type || 'image/png' });
      },
    };
  };
}

test('packYunetBgrTensor writes BGR NCHW [0..255] with zero-padding and stride support', () => {
  const rgbaWidth = 3;
  const rgba = new Uint8ClampedArray([
    10, 20, 30, 255, 40, 50, 60, 255, 99, 99, 99, 255,
    70, 80, 90, 255, 100, 110, 120, 255, 88, 88, 88, 255,
  ]);
  const size = 6;
  const tensor = packYunetBgrTensor(rgba, 2, 2, rgbaWidth, size);
  const plane = size * size;
  assert.equal(tensor.length, 3 * plane);
  // Pixel (0, 0): R=10, G=20, B=30
  assert.equal(tensor[0], 30);
  assert.equal(tensor[plane], 20);
  assert.equal(tensor[2 * plane], 10);
  // Pixel (1, 1): R=100, G=110, B=120
  const idx = size + 1;
  assert.equal(tensor[idx], 120);
  assert.equal(tensor[plane + idx], 110);
  assert.equal(tensor[2 * plane + idx], 100);
  // Padded region must be 0
  assert.equal(tensor[2], 0);
  assert.equal(tensor[plane + 2 * size], 0);
  assert.equal(tensor[2 * plane + 5 * size + 5], 0);
});

test('decodeYunetDetections & nmsBoxes decode OpenCV YuNet outputs, suppress overlaps, filter tiny faces, and sort by area', () => {
  const out = emptyYunetOutputs(640);
  const scale = 0.5; // Photo is 1280px wide

  // Duplicate overlapping large face at stride 16 (higher score vs lower score)
  const bigLandmarks = [
    [220, 200],
    [260, 200],
    [240, 220],
    [225, 242],
    [255, 242],
  ];
  setYunetCandidate(out, 16, 14, 15, 0.94, 240, 220, 100, 120, bigLandmarks);
  setYunetCandidate(out, 16, 14, 16, 0.82, 244, 222, 102, 118, bigLandmarks);

  // Distinct smaller valid face at stride 8
  const smallLandmarks = [
    [70, 80],
    [90, 80],
    [80, 92],
    [72, 104],
    [88, 104],
  ];
  setYunetCandidate(out, 8, 11, 10, 0.91, 80, 92, 48, 56, smallLandmarks);

  // Degenerate micro-face (eyeDist = 2px in 640 space -> 4px in 1280 space < minEyeDist=6)
  const tinyLandmarks = [
    [500, 500],
    [502, 500],
    [501, 501],
    [500, 502],
    [502, 502],
  ];
  setYunetCandidate(out, 8, 62, 62, 0.88, 501, 501, 12, 12, tinyLandmarks);

  const faces = decodeYunetDetections(out, scale);
  assert.equal(faces.length, 2);
  // Sorted by area ascending: smaller face first, larger face second
  assert.ok(faces[0].w * faces[0].h < faces[1].w * faces[1].h);
  // Verify scale inversion (x2)
  assert.ok(Math.abs(faces[0].x - (80 - 24) / scale) < 1e-3);
  assert.ok(Math.abs(faces[0].landmarks[0][0] - 70 / scale) < 1e-3);
  assert.ok(Math.abs(faces[1].score - 0.94) < 1e-5);

  // Direct nmsBoxes check
  const kept = nmsBoxes([
    { score: 0.7, x: 0, y: 0, w: 100, h: 100 },
    { score: 0.9, x: 2, y: 2, w: 98, h: 98 },
    { score: 0.65, x: 300, y: 300, w: 50, h: 50 },
  ]);
  assert.equal(kept.length, 2);
  assert.equal(kept[0].score, 0.9);
  assert.equal(kept[1].score, 0.65);
});

test('estimateSimilarityTransform & invertSimilarityTransform accurately invert 2D rotation, scale, and translation', () => {
  const s = 0.42;
  const angle = (23 * Math.PI) / 180;
  const ca = s * Math.cos(angle);
  const sa = s * Math.sin(angle);
  const tx0 = 420;
  const ty0 = 275;
  const srcPoints = FFHQ_512_TEMPLATE.map(([u, v]) => [
    ca * u - sa * v + tx0,
    sa * u + ca * v + ty0,
  ]);

  const fwd = estimateSimilarityTransform(srcPoints, FFHQ_512_TEMPLATE);
  assert.ok(fwd.a * fwd.a + fwd.b * fwd.b > 0);
  for (let i = 0; i < srcPoints.length; i++) {
    const [x, y] = srcPoints[i];
    const u = fwd.a * x - fwd.b * y + fwd.tx;
    const v = fwd.b * x + fwd.a * y + fwd.ty;
    assert.ok(Math.hypot(u - FFHQ_512_TEMPLATE[i][0], v - FFHQ_512_TEMPLATE[i][1]) < 1e-4);
  }

  const inv = invertSimilarityTransform(fwd);
  for (let i = 0; i < FFHQ_512_TEMPLATE.length; i++) {
    const [u, v] = FFHQ_512_TEMPLATE[i];
    const x = inv.a * u - inv.b * v + inv.tx;
    const y = inv.b * u + inv.a * v + inv.ty;
    assert.ok(Math.hypot(x - srcPoints[i][0], y - srcPoints[i][1]) < 1e-4);
  }

  assert.throws(() => estimateSimilarityTransform([[1, 1], [1, 1], [1, 1], [1, 1], [1, 1]]));
});

test('computeFaceRoi & warpFaceCrop clamp at image boundaries with replicate padding instead of black corners', () => {
  const imgW = 64;
  const imgH = 64;
  const inv = { a: 1, b: 0, tx: -5, ty: -4 }; // Overlaps left & top border of photo at (0,0)
  const roi = computeFaceRoi(inv, imgW, imgH, 32, 2);
  assert.deepEqual(roi, { x: 0, y: 0, width: 29, height: 30 });

  const roiRgba = new Uint8ClampedArray(roi.width * roi.height * 4);
  for (let y = 0; y < roi.height; y++) {
    for (let x = 0; x < roi.width; x++) {
      const i = (y * roi.width + x) * 4;
      roiRgba[i] = 100 + (roi.x + x);
      roiRgba[i + 1] = 120 + (roi.y + y);
      roiRgba[i + 2] = 150;
      roiRgba[i + 3] = 255;
    }
  }

  const crop = warpFaceCrop(roiRgba, roi.width, roi.height, roi.x, roi.y, inv, 32);
  // Top-left mapped to (-5, -4) should replicate pixel (0, 0) => R=100, G=120, not 0
  assert.equal(crop[0], 100);
  assert.equal(crop[1], 120);
  assert.equal(crop[2], 150);
  assert.equal(crop[3], 255);
  // Inside interior at (u=10, v=8) => src=(5, 4) => R=105, G=124
  const interior = (8 * 32 + 10) * 4;
  assert.equal(crop[interior], 105);
  assert.equal(crop[interior + 1], 124);
});

test('faceCropToTensor & tensorToFaceCrop preserve RGB [-1, 1] accuracy, alpha channel, and reject non-finite values', () => {
  const size = 16;
  const orig = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    orig[i * 4] = (i * 17) % 256;
    orig[i * 4 + 1] = (i * 31) % 256;
    orig[i * 4 + 2] = (i * 53) % 256;
    orig[i * 4 + 3] = i === 7 ? 123 : 255;
  }
  const tensor = faceCropToTensor(orig, size);
  assert.equal(tensor.length, 3 * size * size);
  assert.ok(tensor.every(v => v >= -1.0001 && v <= 1.0001));

  const decoded = tensorToFaceCrop(tensor, orig, size);
  for (let i = 0; i < size * size; i++) {
    assert.ok(Math.abs(decoded[i * 4] - orig[i * 4]) <= 1);
    assert.ok(Math.abs(decoded[i * 4 + 1] - orig[i * 4 + 1]) <= 1);
    assert.ok(Math.abs(decoded[i * 4 + 2] - orig[i * 4 + 2]) <= 1);
    assert.equal(decoded[i * 4 + 3], orig[i * 4 + 3]);
  }

  tensor[5] = Number.NaN;
  assert.throws(() => tensorToFaceCrop(tensor, orig, size), /valores no válidos/);
  assert.throws(() => tensorToFaceCrop(new Float32Array(10), orig, size));
});

test('createFaceBlendMask hits 1 at face center, 0 outside oval and on all 4 edges', () => {
  const mask = createFaceBlendMask(GFPGAN_SIZE);
  assert.equal(mask[276 * GFPGAN_SIZE + 256], 1);
  assert.equal(mask[0], 0);
  assert.equal(mask[10 * GFPGAN_SIZE + 256], 0);
  assert.equal(mask[276 * GFPGAN_SIZE + 505], 0);
  assert.equal(mask[(GFPGAN_SIZE - 1) * GFPGAN_SIZE + 256], 0);
  assert.ok(mask.every(v => Number.isFinite(v) && v >= 0 && v <= 1));
});

test('matchFaceColorYCbCr aligns skin color/exposure mean while retaining sharpness details', () => {
  const size = 64;
  const mask = createFaceBlendMask(size);
  const orig = new Uint8ClampedArray(size * size * 4);
  const shifted = new Uint8ClampedArray(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = (y * size + x) * 4;
      const tex = (x + y) % 2 === 0 ? 8 : -8;
      orig[p] = 195 + tex;
      orig[p + 1] = 145 + tex;
      orig[p + 2] = 115 + tex;
      orig[p + 3] = 255;
      // Inject crisp AI detail (+-18) combined with severe green/dark tint shift
      const sharp = (x + y) % 2 === 0 ? 18 : -18;
      shifted[p] = 150 + sharp;
      shifted[p + 1] = 155 + sharp;
      shifted[p + 2] = 95 + sharp;
      shifted[p + 3] = 255;
    }
  }

  const matched = matchFaceColorYCbCr(orig, shifted, mask);
  let sumOrigR = 0, sumOrigG = 0, sumOrigB = 0;
  let sumMatR = 0, sumMatG = 0, sumMatB = 0;
  let count = 0;
  for (let i = 0; i < size * size; i++) {
    if (mask[i] <= 0.5) continue;
    const p = i * 4;
    sumOrigR += orig[p];
    sumOrigG += orig[p + 1];
    sumOrigB += orig[p + 2];
    sumMatR += matched[p];
    sumMatG += matched[p + 1];
    sumMatB += matched[p + 2];
    count++;
  }
  assert.ok(Math.abs(sumMatR / count - sumOrigR / count) < 3);
  assert.ok(Math.abs(sumMatG / count - sumOrigG / count) < 3);
  assert.ok(Math.abs(sumMatB / count - sumOrigB / count) < 3);
  // Sharpness difference between adjacent even/odd checker pixels remains high (~36)
  const centerIdx = (34 * size + 32) * 4;
  const neighborIdx = (34 * size + 33) * 4;
  assert.ok(Math.abs(matched[centerIdx] - matched[neighborIdx]) > 25);
});

test('blendRestoredFaceIntoRoi leaves outer background bit-exact identical and preserves alpha channel', () => {
  const size = 64;
  const mask = createFaceBlendMask(size);
  const roiW = 80;
  const roiH = 80;
  const roiX = 10;
  const roiY = 10;
  const roiRgba = new Uint8ClampedArray(roiW * roiH * 4);
  for (let i = 0; i < roiW * roiH; i++) {
    roiRgba[i * 4] = 40;
    roiRgba[i * 4 + 1] = 50;
    roiRgba[i * 4 + 2] = 60;
    roiRgba[i * 4 + 3] = i === 32 * roiW + 32 ? 0 : i === 0 ? 180 : 255;
  }
  const restored = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    restored[i * 4] = 200;
    restored[i * 4 + 1] = 170;
    restored[i * 4 + 2] = 140;
    restored[i * 4 + 3] = 255;
  }
  // Map photo ROI (x=18..82, y=18..82) 1:1 into crop (0..64)
  const fwd = { a: 1, b: 0, tx: -18, ty: -18 };
  blendRestoredFaceIntoRoi(roiRgba, roiW, roiH, roiX, roiY, restored, mask, fwd, size);

  // Corner (0,0) in ROI -> photo (10,10) outside crop -> untouched + alpha 180 preserved
  assert.deepEqual([...roiRgba.slice(0, 4)], [40, 50, 60, 180]);
  // Face center (34, 34 in crop -> photo 52, 52 -> ROI 42, 42): fully restored
  const centerRoi = (42 * roiW + 42) * 4;
  assert.deepEqual([...roiRgba.slice(centerRoi, centerRoi + 4)], [200, 170, 140, 255]);
  // Transparent cutout pixel inside oval at ROI (32, 32) stays transparent & untouched
  const holeRoi = (32 * roiW + 32) * 4;
  assert.deepEqual([...roiRgba.slice(holeRoi, holeRoi + 4)], [40, 50, 60, 0]);
});

test('runFaceRestorationPipeline handles 0 faces error, WebGPU fallback, and clean CPU session lifecycle', async () => {
  const W = 256;
  const H = 256;
  const imgPixels = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    imgPixels[i * 4] = 160;
    imgPixels[i * 4 + 1] = 120;
    imgPixels[i * 4 + 2] = 100;
    imgPixels[i * 4 + 3] = 255;
  }
  const image = { width: W, height: H };
  const fakeLoadVerified = async () => new Uint8Array([1, 2, 3]).buffer;

  // 1) 0 faces detected -> throws specific Spanish error & releases YuNet session
  let yunetReleased = false;
  const emptyOrt = {
    env: { wasm: {}, webgpu: {} },
    Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } dispose() {} },
    InferenceSession: {
      async create() {
        return {
          inputNames: ['input'],
          outputNames: [],
          async run() { return emptyYunetOutputs(640); },
          async release() { yunetReleased = true; },
        };
      },
    },
  };
  await assert.rejects(
    runFaceRestorationPipeline({
      image,
      adapter: null,
      useCpu: true,
      loadVerifiedModel: fakeLoadVerified,
      ortModule: emptyOrt,
      createCanvas: makeMockCanvasFactory(imgPixels, W, H),
    }),
    /No se detectó ningún rostro claro en la foto\./,
  );
  assert.equal(yunetReleased, true);

  // Build valid 1-face YuNet output
  const oneFaceOut = emptyYunetOutputs(640);
  setYunetCandidate(oneFaceOut, 16, 18, 20, 0.95, 320, 290, 240, 280, [
    [260, 250],
    [380, 250],
    [320, 315],
    [275, 375],
    [365, 375],
  ]);

  // 2) WebGPU failure -> returns { cpuFallback: true } and releases session
  let gpuSessionReleased = false;
  let calls = 0;
  const failingWebGpuOrt = {
    env: { wasm: {}, webgpu: {} },
    Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } dispose() {} },
    InferenceSession: {
      async create(_bytes, opts) {
        calls++;
        if (opts.executionProviders[0] === 'wasm') {
          return {
            inputNames: ['input'],
            async run() { return oneFaceOut; },
            async release() {},
          };
        }
        return {
          inputNames: ['input'],
          outputNames: ['output'],
          async run() { throw Error('WebGPU OOM'); },
          async release() { gpuSessionReleased = true; },
        };
      },
    },
  };
  const fallbackRes = await runFaceRestorationPipeline({
    image,
    adapter: { fake: true },
    useCpu: false,
    loadVerifiedModel: fakeLoadVerified,
    ortModule: failingWebGpuOrt,
    createCanvas: makeMockCanvasFactory(imgPixels, W, H),
  });
  assert.deepEqual(fallbackRes, { cpuFallback: true });
  assert.equal(calls, 2);
  assert.equal(gpuSessionReleased, true);

  // 3) Happy path CPU -> releases YuNet before GFPGAN, disposes tensors, returns full metadata
  const events = [];
  let yunetReleasedBeforeGfpgan = false;
  let yunetReleasedFlag = false;
  let gfpganReleased = false;
  const happyOrt = {
    env: { wasm: {}, webgpu: {} },
    Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } dispose() {} },
    InferenceSession: {
      async create(_bytes, _opts) {
        if (events.length === 0) {
          events.push('create-yunet');
          return {
            inputNames: ['input'],
            async run() { return oneFaceOut; },
            async release() { yunetReleasedFlag = true; events.push('release-yunet'); },
          };
        }
        yunetReleasedBeforeGfpgan = yunetReleasedFlag;
        events.push('create-gfpgan');
        return {
          inputNames: ['input'],
          outputNames: ['output'],
          async run(feeds) {
            return { output: { data: new Float32Array(feeds.input.data), location: 'cpu', dispose() {} } };
          },
          async release() { gfpganReleased = true; events.push('release-gfpgan'); },
        };
      },
    },
  };
  const okRes = await runFaceRestorationPipeline({
    image,
    adapter: null,
    useCpu: true,
    loadVerifiedModel: fakeLoadVerified,
    ortModule: happyOrt,
    createCanvas: makeMockCanvasFactory(imgPixels, W, H),
  });
  assert.equal(yunetReleasedBeforeGfpgan, true);
  assert.equal(gfpganReleased, true);
  assert.equal(okRes.nativeFocus, true);
  assert.equal(okRes.facesCount, 1);
  assert.equal(okRes.route, 'GFPGAN v1.4 · CPU/WASM');
  assert.equal(okRes.width, W);
  assert.equal(okRes.height, H);
  assert.ok(okRes.png instanceof Blob);
});
