import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VITMATTE_MODEL,
  boxFilterFloat,
  morphSeparable1D,
  guidedFilterAlpha,
  shiftAndFeatherAlpha,
  decontaminateCutoutRgba,
  refineCutoutRgba,
  refineCutoutBands,
  buildTrimapFromAlpha,
  packVitMatteTensor,
  runVitMattePipeline,
} from '../cutout-matting.js';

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

function naiveBox(src, w, h, r) {
  const out = new Float32Array(w * h);
  const d = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = -r; dy <= r; dy++) {
        const cy = Math.max(0, Math.min(h - 1, y + dy));
        for (let dx = -r; dx <= r; dx++) {
          const cx = Math.max(0, Math.min(w - 1, x + dx));
          sum += src[cy * w + cx];
        }
      }
      out[y * w + x] = sum / (d * d);
    }
  }
  return out;
}

function naiveMorph(src, w, h, r, isMax) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let best = isMax ? -Infinity : Infinity;
      for (let dy = -r; dy <= r; dy++) {
        const cy = Math.max(0, Math.min(h - 1, y + dy));
        for (let dx = -r; dx <= r; dx++) {
          const cx = Math.max(0, Math.min(w - 1, x + dx));
          const v = src[cy * w + cx];
          best = isMax ? Math.max(best, v) : Math.min(best, v);
        }
      }
      out[y * w + x] = best;
    }
  }
  return out;
}

function installMockOffscreenCanvas() {
  const prev = globalThis.OffscreenCanvas;
  class MockOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
      this.data = new Uint8ClampedArray(w * h * 4);
    }
    getContext() {
      const self = this;
      return {
        canvas: self,
        imageSmoothingQuality: 'high',
        clearRect() {
          self.data.fill(0);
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
          for (let py = 0; py < dh; py++) {
            const ty = dy + py;
            if (ty < 0 || ty >= self.height) continue;
            const srcY = Math.min(src.height - 1, Math.max(0, Math.floor(sy + (py + 0.5) * sh / dh)));
            for (let px = 0; px < dw; px++) {
              const tx = dx + px;
              if (tx < 0 || tx >= self.width) continue;
              const srcX = Math.min(src.width - 1, Math.max(0, Math.floor(sx + (px + 0.5) * sw / dw)));
              const si = (srcY * src.width + srcX) * 4;
              const di = (ty * self.width + tx) * 4;
              self.data[di] = src.data[si];
              self.data[di + 1] = src.data[si + 1];
              self.data[di + 2] = src.data[si + 2];
              self.data[di + 3] = src.data[si + 3];
            }
          }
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
      };
    }
    async convertToBlob({ type = 'image/png' } = {}) {
      return {
        type,
        size: this.data.byteLength,
        width: this.width,
        height: this.height,
        rgba: new Uint8ClampedArray(this.data),
      };
    }
  }
  globalThis.OffscreenCanvas = MockOffscreenCanvas;
  return () => { globalThis.OffscreenCanvas = prev; };
}

test('boxFilterFloat matches naive clamped 2D box filter', () => {
  const w = 13;
  const h = 9;
  const src = new Float32Array(w * h);
  for (let i = 0; i < src.length; i++) src[i] = ((i * 37) % 101) / 100;

  const zero = boxFilterFloat(src, w, h, 0);
  assert.deepEqual(Array.from(zero), Array.from(src));

  for (const r of [1, 2, 4]) {
    const got = boxFilterFloat(src, w, h, r);
    const exp = naiveBox(src, w, h, r);
    for (let i = 0; i < src.length; i++) {
      assert.ok(Math.abs(got[i] - exp[i]) < 1e-5, `r=${r} idx=${i}: ${got[i]} vs ${exp[i]}`);
    }
  }
});

test('morphSeparable1D matches naive erosion and dilation', () => {
  const w = 15;
  const h = 11;
  const src = new Float32Array(w * h);
  for (let i = 0; i < src.length; i++) src[i] = ((i * 53 + 7) % 97) / 96;

  for (const r of [1, 2, 3]) {
    for (const isMax of [false, true]) {
      const got = morphSeparable1D(src, w, h, r, isMax);
      const exp = naiveMorph(src, w, h, r, isMax);
      for (let i = 0; i < src.length; i++) {
        assert.ok(Math.abs(got[i] - exp[i]) < 1e-6, `r=${r} isMax=${isMax} idx=${i}`);
      }
    }
  }
});

test('guidedFilterAlpha sharpens blurry mask to RGB edge while preserving solid interior and far background', () => {
  const w = 48;
  const h = 48;
  const edgeX = 24;
  // Left half dark hair (30, 28, 26), right half bright green foliage (55, 195, 60)
  const rgba = makeRgba(w, h, (x) => (x < edgeX ? [30, 28, 26] : [55, 195, 60]));
  // Coarse blurry prior around edgeX
  const alpha = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = (edgeX - x + 3) / 6;
      alpha[y * w + x] = Math.max(0, Math.min(1, t));
    }
  }

  const out = guidedFilterAlpha(rgba, alpha, w, h, { radius: 4, eps: 1e-4, bandRadius: 6 });

  // Solid interior & far background must stay exact
  for (let y = 0; y < h; y++) {
    assert.equal(out[y * w + 4], 1, 'definite interior unchanged');
    assert.equal(out[y * w + 44], 0, 'definite background unchanged');
  }
  // Right across the sharp RGB edge (x=23 fg vs x=24 bg), contrast must increase vs blurry input
  const midY = 24;
  const inContrast = alpha[midY * w + 23] - alpha[midY * w + 24];
  const outContrast = out[midY * w + 23] - out[midY * w + 24];
  assert.ok(outContrast > inContrast + 0.35, `expected sharper edge contrast: ${outContrast} vs ${inContrast}`);
});

test('shiftAndFeatherAlpha shrinks, expands, and feathers alpha accurately', () => {
  const w = 32;
  const h = 32;
  const alpha = new Float32Array(w * h);
  for (let y = 10; y < 22; y++) {
    for (let x = 10; x < 22; x++) {
      alpha[y * w + x] = 1;
    }
  }
  const sum = arr => arr.reduce((acc, v) => acc + v, 0);
  const baseSum = sum(alpha);

  const shrunk = shiftAndFeatherAlpha(alpha, w, h, { edgeShift: -1.5, feather: 0 });
  const expanded = shiftAndFeatherAlpha(alpha, w, h, { edgeShift: 1.5, feather: 0 });
  assert.ok(sum(shrunk) < baseSum, 'negative edgeShift shrinks mask');
  assert.ok(sum(expanded) > baseSum, 'positive edgeShift expands mask');
  // Fractional shift yields intermediate alpha on the eroded ring
  assert.equal(shrunk[10 * w + 16], 0);
  assert.ok(shrunk[11 * w + 16] > 0 && shrunk[11 * w + 16] < 1);

  const feathered = shiftAndFeatherAlpha(alpha, w, h, { edgeShift: 0, feather: 2 });
  assert.ok(feathered[10 * w + 16] > 0 && feathered[10 * w + 16] < 1, 'feather softens edge');
  assert.ok(feathered[9 * w + 16] > 0, 'feather spreads outward slightly');
  assert.equal(feathered[16 * w + 16], 1, 'center remains solid');
});

test('decontaminateCutoutRgba removes >65 green halo spill on dark hair fringe without touching interior', () => {
  const w = 40;
  const h = 30;
  // Dark hair interior x < 20, strong green bokeh background x >= 24
  // Hair fringe x in [20, 23] has severe green spill (excess > 65) even at high alpha
  const rgba = makeRgba(w, h, (x) => {
    if (x < 20) return [32, 30, 28, 255];
    if (x === 20) return [38, 128, 34, 255]; // green excess = 128 - 36 = 92 (> 65), alpha=0.99
    if (x === 21) return [42, 145, 38, 255]; // green excess = 105, alpha=0.85
    if (x === 22) return [48, 170, 44, 255]; // green excess = 124, alpha=0.55
    return [50, 205, 50, 255];
  });
  const alpha = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = 0;
      if (x < 20) a = 1;
      else if (x === 20) a = 0.99;
      else if (x === 21) a = 0.85;
      else if (x === 22) a = 0.55;
      else a = 0;
      alpha[y * w + x] = a;
    }
  }

  const off = decontaminateCutoutRgba(rgba, alpha, w, h, { despill: 0 });
  const clean = decontaminateCutoutRgba(rgba, alpha, w, h, { despill: 1 });

  const greenExcess = (buf, x, y) => {
    const o = (y * w + x) * 4;
    return buf[o + 1] - (buf[o] + buf[o + 2]) * 0.5;
  };
  const y = 15;
  // Interior pixel x=4 untouched
  const intOff = (y * w + 4) * 4;
  assert.equal(clean.rgba[intOff], 32);
  assert.equal(clean.rgba[intOff + 1], 30);
  assert.equal(clean.rgba[intOff + 2], 28);
  assert.equal(clean.rgba[intOff + 3], 255);

  // despill=0 preserves input green spill
  assert.ok(greenExcess(off.rgba, 20, y) > 85);
  // despill=1 dramatically removes >65 green spill even at alpha=0.99 and mid-alpha fringe
  assert.ok(greenExcess(clean.rgba, 20, y) < 25, `alpha=0.99 spill should drop sharply, got ${greenExcess(clean.rgba, 20, y)}`);
  assert.ok(greenExcess(clean.rgba, 21, y) < 25, `alpha=0.85 spill should drop sharply, got ${greenExcess(clean.rgba, 21, y)}`);
  assert.ok(greenExcess(clean.rgba, 22, y) < 25, `alpha=0.55 spill should drop sharply, got ${greenExcess(clean.rgba, 22, y)}`);
  // Background pixel alpha=0
  assert.equal(clean.rgba[(y * w + 30) * 4 + 3], 0);
});

test('refineCutoutBands matches refineCutoutRgba across overlapping strips', async () => {
  const w = 64;
  const h = 320;
  const rgba = makeRgba(w, h, (x, y) => (x < 32 + Math.round(Math.sin(y / 20) * 4) ? [35, 32, 30] : [50, 190, 55]));
  const prior = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const edge = 32 + Math.sin(y / 20) * 4;
    for (let x = 0; x < w; x++) {
      prior[y * w + x] = Math.round(Math.max(0, Math.min(1, (edge - x + 2) / 4)) * 255);
    }
  }

  const single = refineCutoutRgba(rgba, prior, w, h, { guided: true, guidedRadius: 4, despill: 0.85 });
  const banded = new Uint8ClampedArray(w * h * 4);
  const progress = [];
  await refineCutoutBands({
    readBand: (top, rows) => rgba.subarray(top * w * 4, (top + rows) * w * 4),
    width: w,
    height: h,
    prior,
    options: { guided: true, guidedRadius: 4, despill: 0.85 },
    writeBand: (slice, rows, top) => banded.set(slice, top * w * 4),
    onProgress: pct => progress.push(pct),
    stripH: 128,
  });

  assert.equal(progress[progress.length - 1], 100);
  let maxDiff = 0;
  for (let i = 0; i < banded.length; i++) {
    maxDiff = Math.max(maxDiff, Math.abs(banded[i] - single.rgba[i]));
  }
  assert.ok(maxDiff <= 1, `expected banded output to match single-pass within 1, maxDiff=${maxDiff}`);
});

test('buildTrimapFromAlpha and packVitMatteTensor enforce exact ranges and clamping', () => {
  const w = 64;
  const h = 64;
  const alpha = new Uint8Array(w * h);
  for (let y = 16; y < 48; y++) {
    for (let x = 16; x < 48; x++) alpha[y * w + x] = 255;
  }
  const trimap = buildTrimapFromAlpha(alpha, w, h, { band: 'medium' });
  assert.equal(trimap[0], 0.0);
  assert.equal(trimap[32 * w + 32], 1.0);
  assert.equal(trimap[16 * w + 32], 0.5);

  const rgba = makeRgba(w, h, (x, y) => [x === 0 ? 0 : 255, 127.5 | 0, 255, 255]);
  const tileSize = 16;
  const tensor = packVitMatteTensor(rgba, trimap, w, h, w - 8, h - 8, tileSize);
  assert.equal(tensor.length, 4 * tileSize * tileSize);
  const plane = tileSize * tileSize;
  // First pixel (x=56, y=56) -> rgb=(255,127,255), trimap=0
  assert.ok(Math.abs(tensor[0] - 1) < 1e-6);
  assert.ok(Math.abs(tensor[plane] - (127 / 127.5 - 1)) < 1e-6);
  assert.ok(Math.abs(tensor[2 * plane] - 1) < 1e-6);
  assert.equal(tensor[3 * plane], 0);
  // Out-of-bounds clamped pixel matches edge pixel (x=63, y=63)
  assert.ok(Math.abs(tensor[tileSize - 1] - tensor[7]) < 1e-6);
  // Verify trimap channel contains only [0, 0.5, 1]
  for (let i = 0; i < plane; i++) {
    const t = tensor[3 * plane + i];
    assert.ok(t === 0 || t === 0.5 || t === 1, `unexpected trimap value ${t}`);
  }
});

test('runVitMattePipeline skips empty tiles, locks definite fg/bg, verifies hash, and disposes resources', async () => {
  const restoreCanvas = installMockOffscreenCanvas();
  try {
    // 1024x512 => 3 tiles horizontally (0, 448, 512). Put subject only on far left [0..140]
    // so tile x=448 and tile x=512 have zero unknown pixels and must be skipped.
    const w = 1024;
    const h = 512;
    const photoBitmap = { width: w, height: h, data: makeRgba(w, h, (x) => (x < 100 ? [40, 35, 30, 255] : [60, 190, 60, 255])) };
    const cutoutBitmap = { width: w, height: h, data: makeRgba(w, h, (x) => [0, 0, 0, x < 100 ? 255 : 0]) };

    const seenLoad = [];
    const disposedTensors = [];
    let released = 0;
    let runCalls = 0;

    const fakeOrt = {
      Tensor: class {
        constructor(type, data, dims) {
          this.type = type;
          this.data = data;
          this.dims = dims;
        }
        dispose() { disposedTensors.push('input'); }
      },
      InferenceSession: {
        async create(bytes, opts) {
          assert.equal(opts.executionProviders[0], 'wasm');
          assert.ok(bytes instanceof Uint8Array);
          return {
            inputNames: ['pixel_values'],
            outputNames: ['alphas'],
            async run(feeds) {
              runCalls++;
              const input = feeds.pixel_values;
              assert.deepEqual(input.dims, [1, 4, 512, 512]);
              // Return 0.42 everywhere to prove definite fg (1.0) and definite bg (0.0) stay locked
              const pred = new Float32Array(512 * 512).fill(0.42);
              return {
                alphas: {
                  location: 'cpu',
                  data: pred,
                  dispose() { disposedTensors.push('output'); },
                },
              };
            },
            async release() { released++; },
          };
        },
      },
    };

    const result = await runVitMattePipeline({
      photoBitmap,
      cutoutBitmap,
      band: 'fine',
      backend: 'wasm',
      ortModule: fakeOrt,
      loadVerifiedModel: async (url, sha256) => {
        seenLoad.push({ url, sha256 });
        return new Uint8Array([1, 2, 3]);
      },
    });

    assert.equal(result.ok, true);
    assert.deepEqual(seenLoad, [{ url: VITMATTE_MODEL.url, sha256: VITMATTE_MODEL.sha256 }]);
    assert.equal(runCalls, 1, 'should skip tiles without unknown trimap pixels');
    assert.equal(result.tileCount, 1);
    assert.equal(released, 1, 'session must be released');
    assert.deepEqual(disposedTensors, ['input', 'output'], 'input and output tensors must be disposed');

    // Definite foreground stays 255, definite background stays 0, unknown ring uses ViTMatte prediction (0.42 -> ~107)
    assert.equal(result.rawMask[256 * w + 10], 255, 'definite fg locked to 1.0');
    assert.equal(result.rawMask[256 * w + 900], 0, 'definite bg locked to 0.0');
    assert.ok(Math.abs(result.rawMask[256 * w + 100] - Math.round(0.42 * 255)) <= 1, 'unknown ring takes ViTMatte value');

    // Also verify cleanup when session.run throws
    let errReleased = 0;
    const errDisposed = [];
    const failingOrt = {
      Tensor: class { dispose() { errDisposed.push('input'); } },
      InferenceSession: {
        async create() {
          return {
            inputNames: ['pixel_values'],
            outputNames: ['alphas'],
            async run() { throw Error('boom'); },
            async release() { errReleased++; },
          };
        },
      },
    };
    await assert.rejects(
      runVitMattePipeline({
        photoBitmap,
        cutoutBitmap,
        band: 'fine',
        backend: 'wasm',
        ortModule: failingOrt,
        loadVerifiedModel: async () => new Uint8Array([1]),
      }),
      /boom/
    );
    assert.equal(errReleased, 1, 'session released on error');
    assert.deepEqual(errDisposed, ['input'], 'input tensor disposed on error');
  } finally {
    restoreCanvas();
  }
});
