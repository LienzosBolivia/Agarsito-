import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadAutoFrame() {
  const ctx = vm.createContext({
    Uint8Array,
    Float64Array,
    Int32Array,
    Number,
    Math,
    globalThis: null,
  });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync('auto-frame.js', 'utf8'), ctx);
  return ctx;
}

function forwardCropBox(width, height, ratioWidth, ratioHeight, frameX, frameY, frameSize) {
  const ratio = ratioWidth / ratioHeight;
  const zoom = 1 + Math.max(0, -frameSize) / 100;
  const expand = Math.max(0, frameSize) / 100;
  const cropWidth = Math.max(1, Math.round(Math.min(width, height * ratio) / zoom * (1 + expand)));
  const cropHeight = Math.max(1, Math.round(Math.min(height, width / ratio) / zoom * (1 + expand)));
  return {
    x: Math.round((width - cropWidth) / 2 + (frameX - 50) / 100 * Math.max(width - cropWidth, width * 0.24)),
    y: Math.round((height - cropHeight) / 2 + (frameY - 50) / 100 * Math.max(height - cropHeight, height * 0.24)),
    width: cropWidth,
    height: cropHeight,
  };
}

function paintPersonMask(w, h, { cx, topY, headW = 24, headH = 30, bodyW = 60, bodyH = 110 }) {
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Head ellipse
      const hrx = headW / 2;
      const hry = headH / 2;
      const hcy = topY + hry;
      const inHead = ((x - cx) / hrx) ** 2 + ((y - hcy) / hry) ** 2 <= 1;
      // Shoulders/torso block below head
      const inBody =
        y >= topY + headH - 2 &&
        y < topY + headH + bodyH &&
        Math.abs(x - cx) <= bodyW / 2;
      if (inHead || inBody) mask[y * w + x] = 255;
    }
  }
  return mask;
}

test('off-center left and right subjects are centered symmetrically with expected top margin', () => {
  const { computeAutoFrameParams } = loadAutoFrame();
  const iw = 1000, ih = 800, mw = 200, mh = 160;

  for (const cx of [65, 145]) {
    const mask = paintPersonMask(mw, mh, { cx, topY: 28, headW: 26, headH: 30, bodyW: 56, bodyH: 90 });
    const res = computeAutoFrameParams({
      alphaBytes: mask,
      maskWidth: mw,
      maskHeight: mh,
      imageWidth: iw,
      imageHeight: ih,
      ratioWidth: 4,
      ratioHeight: 5,
      topMarginRatio: 0.08,
    });
    assert.ok(res, 'Expected auto-frame result');
    const box = forwardCropBox(iw, ih, 4, 5, res.frameX, res.frameY, res.frameSize);
    const left = res.headLeft - box.x;
    const right = (box.x + box.width) - res.headRight;
    assert.ok(Math.abs(left - right) <= 6, `Margins should match symmetrically: left=${left}, right=${right}`);
    assert.ok(Math.abs(res.topMarginPct - 8) <= 1.5, `Expected ~8% top margin, got ${res.topMarginPct}%`);
  }
});

test('excessive headroom zooms in gently while maintaining top margin', () => {
  const { computeAutoFrameParams } = loadAutoFrame();
  const iw = 1000, ih = 1000, mw = 200, mh = 200;
  // Person sits low in the frame (huge sky above head)
  const mask = paintPersonMask(mw, mh, { cx: 100, topY: 110, headW: 24, headH: 26, bodyW: 52, bodyH: 60 });
  const res = computeAutoFrameParams({
    alphaBytes: mask,
    maskWidth: mw,
    maskHeight: mh,
    imageWidth: iw,
    imageHeight: ih,
    ratioWidth: 1,
    ratioHeight: 1,
    topMarginRatio: 0.08,
  });
  assert.ok(res.frameSize < 0, `Expected gentle zoom-in (<0), got ${res.frameSize}`);
  assert.ok(Math.abs(res.topMarginPct - 8) <= 1.5, `Expected ~8% top margin, got ${res.topMarginPct}%`);
  assert.ok(Math.abs(res.leftMarginPx - res.rightMarginPx) <= 6);
});

test('subject touching top edge still creates configured top margin', () => {
  const { computeAutoFrameParams } = loadAutoFrame();
  const iw = 800, ih = 1000, mw = 160, mh = 200;
  const mask = paintPersonMask(mw, mh, { cx: 80, topY: 0, headW: 26, headH: 30, bodyW: 60, bodyH: 130 });
  const res = computeAutoFrameParams({
    alphaBytes: mask,
    maskWidth: mw,
    maskHeight: mh,
    imageWidth: iw,
    imageHeight: ih,
    ratioWidth: 4,
    ratioHeight: 5,
    topMarginRatio: 0.12,
  });
  assert.ok(res.topMarginPx > 0, 'Expected positive headroom above subject touching top');
  assert.ok(Math.abs(res.topMarginPct - 12) <= 1.5, `Expected ~12% top margin, got ${res.topMarginPct}%`);
});

test('noisy single stray pixels do not skew head detection', () => {
  const { analyzeSubjectMask } = loadAutoFrame();
  const mw = 200, mh = 200;
  const mask = paintPersonMask(mw, mh, { cx: 110, topY: 40, headW: 24, headH: 28, bodyW: 54, bodyH: 90 });
  // Sprinkle isolated 1px noise at very top and far left
  mask[2 * mw + 5] = 255;
  mask[5 * mw + 190] = 255;
  const res = analyzeSubjectMask(mask, mw, mh, { imageWidth: 1000, imageHeight: 1000 });
  assert.ok(res.headTopY > 150, `Top noise should be ignored, got headTopY=${res.headTopY}`);
  assert.ok(Math.abs(res.headCenterX - 550) <= 20, `Expected head centered near 550, got ${res.headCenterX}`);
});

test('couple (two heads side by side) centers midpoint between outer edges', () => {
  const { computeAutoFrameParams } = loadAutoFrame();
  const mw = 200, mh = 160, iw = 1000, ih = 800;
  const leftPerson = paintPersonMask(mw, mh, { cx: 70, topY: 34, headW: 20, headH: 26, bodyW: 40, bodyH: 80 });
  const rightPerson = paintPersonMask(mw, mh, { cx: 150, topY: 34, headW: 20, headH: 26, bodyW: 40, bodyH: 80 });
  const combined = new Uint8Array(mw * mh);
  for (let i = 0; i < combined.length; i++) combined[i] = Math.max(leftPerson[i], rightPerson[i]);

  const res = computeAutoFrameParams({
    alphaBytes: combined,
    maskWidth: mw,
    maskHeight: mh,
    imageWidth: iw,
    imageHeight: ih,
    ratioWidth: 5,
    ratioHeight: 4,
    topMarginRatio: 0.08,
  });
  // Midpoint between cx=70 and cx=150 is 110 -> 550px in 1000px image
  assert.ok(Math.abs(res.headCenterX - 550) <= 15, `Expected midpoint ~550, got ${res.headCenterX}`);
  assert.ok(Math.abs(res.leftMarginPx - res.rightMarginPx) <= 8);
});

test('rotated mask shifts head center consistently and empty mask returns null', () => {
  const { analyzeSubjectMask, computeAutoFrameParams } = loadAutoFrame();
  const mw = 200, mh = 200;
  const empty = new Uint8Array(mw * mh);
  assert.equal(computeAutoFrameParams({
    alphaBytes: empty, maskWidth: mw, maskHeight: mh, imageWidth: 1000, imageHeight: 1000, ratioWidth: 1, ratioHeight: 1,
  }), null);

  // Subject sits near top-center; clockwise 90deg rotation moves top-center to right-middle
  const mask = paintPersonMask(mw, mh, { cx: 100, topY: 20, headW: 24, headH: 24, bodyW: 40, bodyH: 50 });
  const unrotated = analyzeSubjectMask(mask, mw, mh, { imageWidth: 1000, imageHeight: 1000, rotationDeg: 0 });
  const rotated = analyzeSubjectMask(mask, mw, mh, { imageWidth: 1000, imageHeight: 1000, rotationDeg: 90 });
  assert.ok(Math.abs(unrotated.headCenterX - 500) <= 15);
  assert.ok(rotated.headCenterX > 650, `Expected 90deg rotated subject on right side, got ${rotated.headCenterX}`);
});
