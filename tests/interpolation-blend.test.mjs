import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadInterpolation(extra = {}) {
  const ctx = vm.createContext({
    Uint8ClampedArray,
    Uint8Array,
    Number,
    Math,
    Error,
    Promise,
    Blob,
    globalThis: null,
    ...extra,
  });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync('interpolation-blend.js', 'utf8'), ctx);
  return ctx;
}

function makeFakeCanvas(width, height, initialRgba) {
  let buffer = initialRgba
    ? new Uint8ClampedArray(initialRgba)
    : new Uint8ClampedArray(width * height * 4);
  const canvas = {
    width,
    height,
    getContext() {
      return {
        imageSmoothingQuality: 'high',
        clearRect() {
          buffer = new Uint8ClampedArray(canvas.width * canvas.height * 4);
        },
        drawImage(src) {
          if (src && src.__rgba) {
            buffer = new Uint8ClampedArray(src.__rgba);
          }
        },
        createImageData(w, h) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        getImageData() {
          return { width: canvas.width, height: canvas.height, data: new Uint8ClampedArray(buffer) };
        },
        putImageData(img) {
          buffer = new Uint8ClampedArray(img.data);
        },
      };
    },
    convertToBlob: async () => new Blob([buffer], { type: 'image/png' }),
    __getBuffer: () => buffer,
  };
  return canvas;
}

test('blendRgbaBuffers blends 0%, 50%, 100%, alpha channel, and clamps out-of-range alpha', () => {
  const { blendRgbaBuffers } = loadInterpolation();
  const before = new Uint8ClampedArray([0, 100, 200, 100]);
  const after = new Uint8ClampedArray([100, 200, 0, 200]);
  const out = new Uint8ClampedArray(4);

  blendRgbaBuffers(before, after, 0, out);
  assert.deepEqual([...out], [0, 100, 200, 100]);

  blendRgbaBuffers(before, after, 0.5, out);
  assert.deepEqual([...out], [50, 150, 100, 150]);

  blendRgbaBuffers(before, after, 1, out);
  assert.deepEqual([...out], [100, 200, 0, 200]);

  blendRgbaBuffers(before, after, -0.5, out);
  assert.deepEqual([...out], [0, 100, 200, 100]);

  blendRgbaBuffers(before, after, 1.8, out);
  assert.deepEqual([...out], [100, 200, 0, 200]);
});

test('renderSplitInterpolationCanvas keeps left side as before and right side as blended', () => {
  const created = [];
  const doc = {
    createElement() {
      const c = makeFakeCanvas(4, 2);
      created.push(c);
      return c;
    },
  };
  const { renderSplitInterpolationCanvas } = loadInterpolation({ document: doc });
  const beforePixels = new Uint8ClampedArray(4 * 2 * 4);
  const afterPixels = new Uint8ClampedArray(4 * 2 * 4);
  for (let i = 0; i < 8; i++) {
    beforePixels.set([20, 40, 60, 255], i * 4);
    afterPixels.set([220, 240, 160, 255], i * 4);
  }
  const beforeSource = { width: 4, height: 2, __rgba: beforePixels };
  const afterSource = { width: 4, height: 2, __rgba: afterPixels };

  const target = makeFakeCanvas(4, 2);
  const ok = renderSplitInterpolationCanvas(target, beforeSource, afterSource, {
    alpha: 0.5,
    split: 0.5,
    showSplit: true,
    maxSide: 100,
  });
  assert.equal(ok, true);
  const buf = target.__getBuffer();
  // Row 0, cols 0..1 -> before [20,40,60,255]; cols 2..3 -> 50% blend [120,140,110,255]
  assert.deepEqual([...buf.slice(0, 4)], [20, 40, 60, 255]);
  assert.deepEqual([...buf.slice(4, 8)], [20, 40, 60, 255]);
  assert.deepEqual([...buf.slice(8, 12)], [120, 140, 110, 255]);
  assert.deepEqual([...buf.slice(12, 16)], [120, 140, 110, 255]);

  // showSplit: false blends the full image
  renderSplitInterpolationCanvas(target, beforeSource, afterSource, {
    alpha: 0.5,
    split: 0.5,
    showSplit: false,
    maxSide: 100,
  });
  const fullBuf = target.__getBuffer();
  assert.deepEqual([...fullBuf.slice(0, 4)], [120, 140, 110, 255]);
  assert.deepEqual([...fullBuf.slice(12, 16)], [120, 140, 110, 255]);
});

test('blendBlobsToPng returns PNG blob with blended pixels and short-circuits 0%/100%', async () => {
  const beforeData = new Uint8ClampedArray([0, 0, 0, 255, 100, 100, 100, 255]);
  const afterData = new Uint8ClampedArray([200, 100, 50, 255, 200, 200, 200, 255]);
  const beforeBlob = new Blob(['before'], { type: 'image/png' });
  const afterBlob = new Blob(['after'], { type: 'image/png' });

  const { blendBlobsToPng } = loadInterpolation({
    createImageBitmap: async blob => ({
      width: 2,
      height: 1,
      __rgba: blob === beforeBlob ? beforeData : afterData,
      close() {},
    }),
    OffscreenCanvas: function (w, h) {
      return makeFakeCanvas(w, h);
    },
  });

  assert.equal(await blendBlobsToPng(beforeBlob, afterBlob, 0), beforeBlob);
  assert.equal(await blendBlobsToPng(beforeBlob, afterBlob, 1), afterBlob);

  const blended = await blendBlobsToPng(beforeBlob, afterBlob, 0.5);
  assert.equal(blended.type, 'image/png');
  const bytes = new Uint8Array(await blended.arrayBuffer());
  assert.deepEqual([...bytes], [100, 50, 25, 255, 150, 150, 150, 255]);
});
