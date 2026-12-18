import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SPAN_X2_MODEL,
  gaussianKernel,
  convolveSeparable,
  estimateBlurSigma,
  rlIterationsForSigma,
  deconvolveRLTVTile,
  rgbaToPlanarRgb01,
  writeSpanTileToImageData,
  runOpticalDeconvPipeline,
  runSharpHdPipeline,
} from '../sharpness-hd.js';

function makeRgba(width, height, fill) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const [r, g, b, a = 255] = fill(x, y);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return data;
}

function blurRgba(rgba, width, height, sigma) {
  const kernel = gaussianKernel(sigma);
  const rad = (kernel.length - 1) >> 1;
  const n = width * height;
  const src = new Float32Array(n);
  const dst = new Float32Array(n);
  const tmp = new Float32Array(n);
  const out = new Uint8ClampedArray(rgba);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < n; i++) src[i] = rgba[i * 4 + c];
    convolveSeparable(src, dst, tmp, width, height, rad, kernel);
    for (let i = 0; i < n; i++) out[i * 4 + c] = Math.max(0, Math.min(255, Math.round(dst[i])));
  }
  return out;
}

function psnrRgb(a, b) {
  let sse = 0;
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const d = a[i + c] - b[i + c];
      sse += d * d;
      count++;
    }
  }
  const mse = sse / count;
  return mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse);
}

function makeMockCanvasFactory() {
  const canvases = [];
  function createCanvas(w, h) {
    const canvas = {
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
      getContext() {
        const self = this;
        const ctx = {
          canvas: self,
          imageSmoothingQuality: 'high',
          createImageData(iw, ih) {
            return { width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) };
          },
          getImageData(x, y, rw, rh) {
            const out = new Uint8ClampedArray(rw * rh * 4);
            for (let row = 0; row < rh; row++) {
              const sy = y + row;
              if (sy < 0 || sy >= self.height) continue;
              const sStart = (sy * self.width + x) * 4;
              const dStart = row * rw * 4;
              out.set(self.data.subarray(sStart, sStart + rw * 4), dStart);
            }
            return { width: rw, height: rh, data: out };
          },
          putImageData(img, dx, dy) {
            for (let row = 0; row < img.height; row++) {
              const ty = dy + row;
              if (ty < 0 || ty >= self.height) continue;
              const sStart = row * img.width * 4;
              const dStart = (ty * self.width + dx) * 4;
              self.data.set(img.data.subarray(sStart, sStart + img.width * 4), dStart);
            }
          },
          drawImage(src, a, b, c, d, e, f, g, h2) {
            let sx = 0, sy = 0, sw = src.width, sh = src.height;
            let dx = 0, dy = 0, dw = src.width, dh = src.height;
            if (arguments.length === 3) {
              dx = a; dy = b;
            } else if (arguments.length === 5) {
              dx = a; dy = b; dw = c; dh = d;
            } else if (arguments.length === 9) {
              sx = a; sy = b; sw = c; sh = d;
              dx = e; dy = f; dw = g; dh = h2;
            }
            if (self.data.length !== self.width * self.height * 4) {
              self.data = new Uint8ClampedArray(self.width * self.height * 4);
            }
            for (let y = 0; y < dh; y++) {
              const ty = dy + y;
              if (ty < 0 || ty >= self.height) continue;
              const srcY = Math.min(src.height - 1, Math.max(0, sy + Math.floor((y * sh) / dh)));
              for (let x = 0; x < dw; x++) {
                const tx = dx + x;
                if (tx < 0 || tx >= self.width) continue;
                const srcX = Math.min(src.width - 1, Math.max(0, sx + Math.floor((x * sw) / dw)));
                const si = (srcY * src.width + srcX) * 4;
                const di = (ty * self.width + tx) * 4;
                self.data[di] = src.data[si];
                self.data[di + 1] = src.data[si + 1];
                self.data[di + 2] = src.data[si + 2];
                self.data[di + 3] = src.data[si + 3];
              }
            }
          },
        };
        return ctx;
      },
      async convertToBlob({ type = 'image/png' } = {}) {
        return new Blob([this.data], { type });
      },
    };
    canvases.push(canvas);
    return canvas;
  }
  return { createCanvas, canvases };
}

test('gaussianKernel and convolveSeparable normalize, preserve constants, and stay symmetric', () => {
  const kernel = gaussianKernel(1.2);
  const sum = kernel.reduce((acc, v) => acc + v, 0);
  assert.ok(Math.abs(sum - 1) < 1e-6, `Expected kernel sum ~1, got ${sum}`);
  const mid = (kernel.length - 1) >> 1;
  for (let i = 1; i <= mid; i++) {
    assert.ok(Math.abs(kernel[mid - i] - kernel[mid + i]) < 1e-7);
  }

  const w = 17, h = 17;
  const constant = new Float32Array(w * h).fill(0.42);
  const dst = new Float32Array(w * h);
  const tmp = new Float32Array(w * h);
  convolveSeparable(constant, dst, tmp, w, h, mid, kernel);
  for (let i = 0; i < dst.length; i++) {
    assert.ok(Math.abs(dst[i] - 0.42) < 1e-5);
  }

  const impulse = new Float32Array(w * h);
  impulse[8 * w + 8] = 1;
  convolveSeparable(impulse, dst, tmp, w, h, mid, kernel);
  assert.ok(Math.abs(dst[8 * w + 6] - dst[8 * w + 10]) < 1e-7);
  assert.ok(Math.abs(dst[6 * w + 8] - dst[10 * w + 8]) < 1e-7);
  assert.ok(dst[8 * w + 8] > dst[8 * w + 9]);
});

test('estimateBlurSigma responds to blur, clamps range, and ignores transparent edges', () => {
  const w = 64, h = 64;
  const sharp = makeRgba(w, h, x => (x < 32 ? [25, 25, 25] : [230, 230, 230]));
  const blurred = blurRgba(sharp, w, h, 1.5);
  const sSharp = estimateBlurSigma(sharp, w, h);
  const sBlur = estimateBlurSigma(blurred, w, h);

  assert.ok(sSharp >= 0.80 && sSharp <= 1.45);
  assert.ok(sBlur >= 0.80 && sBlur <= 1.45);
  assert.ok(sBlur > sSharp, `Expected blurred sigma (${sBlur}) > sharp sigma (${sSharp})`);

  const heavyBlur = blurRgba(sharp, w, h, 4.0);
  const sHeavy = estimateBlurSigma(heavyBlur, w, h);
  assert.equal(sHeavy, 1.45);

  // Transparent step edges should be ignored and return fallback 1.05.
  const transparentEdge = makeRgba(w, h, x => (x < 32 ? [20, 20, 20, 0] : [240, 240, 240, 0]));
  assert.equal(estimateBlurSigma(transparentEdge, w, h), 1.05);

  assert.equal(rlIterationsForSigma(0.80), 12);
  assert.equal(rlIterationsForSigma(1.45), 18);
  assert.ok(rlIterationsForSigma(1.15) >= 12 && rlIterationsForSigma(1.15) <= 18);
});

test('deconvolveRLTVTile improves blurred edge PSNR, keeps chroma neutral, respects alpha and Sobel mask', () => {
  const w = 64, h = 64;
  const gt = makeRgba(w, h, (x, y) => {
    const edge = x >= 32;
    const base = edge ? 190 : 70;
    const alpha = y < 4 ? 0 : y < 8 ? 128 : 255;
    // Slight warm tint to verify additive luminance update keeps chroma deltas equal.
    return [base + 18, base, base - 12, alpha];
  });
  const blurred = blurRgba(gt, w, h, 1.2);
  const { data: sharp, sigma, iterations } = deconvolveRLTVTile(blurred, w, h, { sigma: 1.2 });

  assert.equal(sigma, 1.2);
  assert.ok(iterations >= 12 && iterations <= 18);
  assert.ok(psnrRgb(sharp, gt) > psnrRgb(blurred, gt), 'Expected RL-TV to improve PSNR over blurred input');

  // Transparent pixels untouched, alpha preserved verbatim.
  for (let i = 0; i < gt.length; i += 4) {
    assert.equal(sharp[i + 3], blurred[i + 3]);
    if (blurred[i + 3] === 0) {
      assert.equal(sharp[i], blurred[i]);
      assert.equal(sharp[i + 1], blurred[i + 1]);
      assert.equal(sharp[i + 2], blurred[i + 2]);
    }
  }

  // Interior pixels not hitting [0, 255] keep R-G and G-B hue differences unchanged.
  for (let y = 16; y < 48; y++) {
    for (let x = 20; x < 44; x++) {
      const i = (y * w + x) * 4;
      const dRG0 = blurred[i] - blurred[i + 1];
      const dGB0 = blurred[i + 1] - blurred[i + 2];
      assert.ok(Math.abs((sharp[i] - sharp[i + 1]) - dRG0) <= 1);
      assert.ok(Math.abs((sharp[i + 1] - sharp[i + 2]) - dGB0) <= 1);
    }
  }

  // Flat noisy area changes significantly less than high-contrast edge area.
  const noisy = makeRgba(64, 64, (x, y) => {
    const noise = ((x * 37 + y * 17) % 3) - 1;
    const edge = x >= 40 ? 180 : 80;
    const v = x < 24 ? 128 + noise : edge;
    return [v, v, v, 255];
  });
  const noisyOut = deconvolveRLTVTile(noisy, 64, 64, { sigma: 1.1 }).data;
  let flatSum = 0, flatN = 0, edgeSum = 0, edgeN = 0;
  for (let y = 16; y < 48; y++) {
    for (let x = 4; x < 20; x++) {
      const i = (y * 64 + x) * 4;
      flatSum += Math.abs(noisyOut[i] - noisy[i]);
      flatN++;
    }
    for (let x = 36; x < 44; x++) {
      const i = (y * 64 + x) * 4;
      edgeSum += Math.abs(noisyOut[i] - noisy[i]);
      edgeN++;
    }
  }
  assert.ok(flatSum / flatN < (edgeSum / edgeN) * 0.25, `Flat change ${flatSum / flatN} should be far below edge change ${edgeSum / edgeN}`);
});

test('deconvolveRLTVTile matches full pass across tile seam with halo=20', () => {
  const w = 96, h = 48;
  const img = makeRgba(w, h, (x, y) => {
    const v = 50 + (((x >> 2) + (y >> 3)) & 1) * 140;
    return [v, Math.min(255, v + 10), Math.max(0, v - 10), 255];
  });
  const blurred = blurRgba(img, w, h, 1.25);
  const full = deconvolveRLTVTile(blurred, w, h, { sigma: 1.25, iterations: 15 }).data;

  // Compute right half [48..96) with halo=20 => [28..96)
  const halo = 20;
  const left = 48 - halo;
  const tw = w - left;
  const sub = new Uint8ClampedArray(tw * h * 4);
  for (let y = 0; y < h; y++) {
    sub.set(blurred.subarray((y * w + left) * 4, (y * w + w) * 4), y * tw * 4);
  }
  const tiled = deconvolveRLTVTile(sub, tw, h, { sigma: 1.25, iterations: 15 }).data;

  let maxDiff = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 48; x < w; x++) {
      const fi = (y * w + x) * 4;
      const ti = (y * tw + (x - left)) * 4;
      for (let c = 0; c < 3; c++) {
        maxDiff = Math.max(maxDiff, Math.abs(full[fi + c] - tiled[ti + c]));
      }
    }
  }
  assert.ok(maxDiff <= 1, `Expected tile seam diff <= 1, got ${maxDiff}`);
});

test('rgbaToPlanarRgb01 and writeSpanTileToImageData handle packing, crop, alpha, and validation', () => {
  const rgba = makeRgba(4, 3, (x, y) => [x * 50, y * 100, 255, x === 0 && y === 0 ? 0 : 255]);
  const planar = rgbaToPlanarRgb01(rgba, 4, 3, 1, 1, 2, 2);
  assert.equal(planar.length, 3 * 4);
  assert.ok(Math.abs(planar[0] - 50 / 255) < 1e-6); // R at (1,1)
  assert.ok(Math.abs(planar[4] - 100 / 255) < 1e-6); // G at (1,1)
  assert.ok(Math.abs(planar[8] - 1.0) < 1e-6); // B at (1,1)
  assert.ok(Math.abs(planar[1] - 100 / 255) < 1e-6); // R at (2,1)

  const tensorW = 4, tensorH = 4, plane = tensorW * tensorH;
  const outTensor = new Float32Array(3 * plane);
  outTensor.fill(0.5);
  // Mark (cropX2=1, cropY2=1) -> pixel (0,0) in 2x2 output as 1.0, 0.0, 0.25
  const si = 1 * tensorW + 1;
  outTensor[si] = 1.0;
  outTensor[plane + si] = 0.0;
  outTensor[2 * plane + si] = 0.25;
  const tile = { width: 2, height: 2, data: makeRgba(2, 2, (x, y) => [10, 20, 30, x === 1 && y === 0 ? 0 : 200]) };
  writeSpanTileToImageData(outTensor, tensorW, tensorH, 1, 1, tile);
  assert.deepEqual([...tile.data.subarray(0, 4)], [255, 0, 64, 200]);
  // Transparent pixel kept unchanged
  assert.deepEqual([...tile.data.subarray(4, 8)], [10, 20, 30, 0]);

  assert.throws(() => writeSpanTileToImageData(new Float32Array(10), tensorW, tensorH, 0, 0, tile));
  outTensor[si] = Number.NaN;
  assert.throws(() => writeSpanTileToImageData(outTensor, tensorW, tensorH, 1, 1, tile));
  outTensor[si] = Number.POSITIVE_INFINITY;
  assert.throws(() => writeSpanTileToImageData(outTensor, tensorW, tensorH, 1, 1, tile));
});

test('runOpticalDeconvPipeline returns native 1x metadata and blob', async () => {
  const { createCanvas } = makeMockCanvasFactory();
  const image = { width: 32, height: 24, data: makeRgba(32, 24, x => (x < 16 ? [40, 40, 40] : [210, 210, 210])) };
  const phases = [];
  const res = await runOpticalDeconvPipeline({
    image,
    report: msg => phases.push(msg),
    createCanvas,
  });
  assert.equal(res.nativeFocus, true);
  assert.equal(res.sharpMode, 'deconv');
  assert.equal(res.width, 32);
  assert.equal(res.height, 24);
  assert.ok(res.sigma >= 0.80 && res.sigma <= 1.45);
  assert.ok(res.iterations >= 12 && res.iterations <= 18);
  assert.ok(res.png instanceof Blob);
  assert.ok(phases.length >= 2);
});

function makeMockOrt({ failProbe = false, probeDiverge = false, nanOutput = false, badDims = false, failRun = false, onRelease = () => {} } = {}) {
  class MockTensor {
    constructor(type, data, dims) {
      this.type = type;
      this.data = data;
      this.dims = dims;
      this.location = 'cpu';
      this.disposed = false;
    }
    dispose() { this.disposed = true; }
  }
  return {
    env: { wasm: {}, webgpu: {} },
    Tensor: MockTensor,
    InferenceSession: {
      async create(_bytes, opts) {
        const isGpu = opts.executionProviders?.[0] === 'webgpu';
        return {
          inputNames: [SPAN_X2_MODEL.inputName],
          outputNames: [SPAN_X2_MODEL.outputName],
          async run(feeds) {
            if (failRun && isGpu) throw new Error('gpu run boom');
            const inp = feeds[SPAN_X2_MODEL.inputName];
            const [, c, h, w] = inp.dims;
            if (failProbe && isGpu && h === 16) throw new Error('probe failed');
            const outH = badDims && isGpu ? h : h * 2;
            const outW = w * 2;
            const out = new Float32Array(c * outH * outW);
            for (let ch = 0; ch < c; ch++) {
              for (let y = 0; y < outH; y++) {
                const sy = Math.min(h - 1, y >> 1);
                for (let x = 0; x < outW; x++) {
                  const sx = Math.min(w - 1, x >> 1);
                  let v = inp.data[ch * h * w + sy * w + sx];
                  if (isGpu && probeDiverge && h === 16) v = Math.min(1, v + 0.1);
                  out[ch * outH * outW + y * outW + x] = v;
                }
              }
            }
            if (nanOutput && !isGpu) out[0] = Number.NaN;
            if (nanOutput && isGpu && h === 16) out[0] = Number.NaN;
            return { [SPAN_X2_MODEL.outputName]: new MockTensor('float32', out, [1, c, outH, outW]) };
          },
          async release() { onRelease(isGpu ? 'webgpu' : 'wasm'); },
        };
      },
    },
  };
}

test('runSharpHdPipeline verifies model hash, releases session, streams large mode, and falls back from bad WebGPU', async () => {
  const { createCanvas } = makeMockCanvasFactory();
  const image = { width: 20, height: 16, data: makeRgba(20, 16, x => (x < 10 ? [30, 60, 90] : [200, 180, 160])) };
  let verifiedArgs;
  const released = [];
  const res = await runSharpHdPipeline({
    image,
    adapter: null,
    useCpu: true,
    loadVerifiedModel: async (url, sha256) => {
      verifiedArgs = { url, sha256 };
      return new Uint8Array([1, 2, 3]);
    },
    ortModule: makeMockOrt({ onRelease: ep => released.push(ep) }),
    createCanvas,
  });
  assert.deepEqual(verifiedArgs, { url: SPAN_X2_MODEL.url, sha256: SPAN_X2_MODEL.sha256 });
  assert.equal(res.super2, true);
  assert.equal(res.sharpMode, 'sharp_hd');
  assert.equal(res.width, 20);
  assert.equal(res.height, 16);
  assert.ok(res.png instanceof Blob);
  assert.deepEqual(released, ['wasm']);

  // Streaming bands path (large: true) + session release on error.
  let bandFinished = false, bandAborted = false, flushed = 0;
  const bandCanvas = createCanvas(40, 32).getContext('2d');
  const streamRes = await runSharpHdPipeline({
    image,
    adapter: null,
    useCpu: true,
    large: true,
    loadVerifiedModel: async () => new Uint8Array([1]),
    restorationSource: img => {
      const c = createCanvas(img.width, img.height).getContext('2d');
      c.drawImage(img, 0, 0);
      return c;
    },
    createBands: () => ({
      begin() {},
      drawBase() {},
      getImageData: (...a) => bandCanvas.getImageData(...a),
      putImageData: (...a) => bandCanvas.putImageData(...a),
      async flush() { flushed++; },
      async finish() { bandFinished = true; return { png: new Blob(['ok']), idat: [[0, 2]] }; },
      async abort() { bandAborted = true; },
    }),
    ortModule: makeMockOrt(),
    createCanvas,
  });
  assert.equal(bandFinished, true);
  assert.equal(bandAborted, true); // called in finally; real encoder ignores abort after finish
  assert.ok(flushed >= 1);
  assert.deepEqual(streamRes.idat, [[0, 2]]);

  // Error path releases session.
  const errReleased = [];
  await assert.rejects(() => runSharpHdPipeline({
    image,
    adapter: null,
    useCpu: true,
    loadVerifiedModel: async () => new Uint8Array([1]),
    ortModule: makeMockOrt({ nanOutput: true, onRelease: ep => errReleased.push(ep) }),
    createCanvas,
  }));
  assert.deepEqual(errReleased, ['wasm']);

  // WebGPU probe failures return { cpuFallback: true } and release both sessions.
  const adapter = { limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024, maxBufferSize: 128 * 1024 * 1024 } };
  for (const opts of [{ failProbe: true }, { probeDiverge: true }, { badDims: true }, { nanOutput: true }]) {
    const r = [];
    const fallback = await runSharpHdPipeline({
      image,
      adapter,
      useCpu: false,
      loadVerifiedModel: async () => new Uint8Array([1]),
      ortModule: makeMockOrt({ ...opts, onRelease: ep => r.push(ep) }),
      createCanvas,
    });
    assert.deepEqual(fallback, { cpuFallback: true }, `Expected cpuFallback for ${JSON.stringify(opts)}`);
    assert.ok(r.includes('webgpu'), `Expected webgpu session released for ${JSON.stringify(opts)}`);
  }
});
