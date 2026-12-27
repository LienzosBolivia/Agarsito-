import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadBrushAndFrame() {
  const ctx = vm.createContext({
    Math,
    Number,
    Map,
    Set,
    Date,
    performance: { now: () => 0 },
    navigator: {},
    globalThis: null,
  });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync('brush-gesture.js', 'utf8'), ctx);
  vm.runInContext(fs.readFileSync('frame-geometry.js', 'utf8'), ctx);
  return ctx;
}

function makeTarget() {
  const listeners = new Map();
  return {
    captured: new Set(),
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
    },
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      const list = listeners.get(key) || [];
      listeners.set(key, list.filter(item => item !== fn));
    },
    dispatch(type, event, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      for (const fn of [...(listeners.get(key) || [])]) fn(event);
    },
    setPointerCapture(id) {
      this.captured.add(id);
    },
  };
}

function ev(pointerId, clientX, clientY, extra = {}) {
  let prevented = false;
  let stopped = false;
  return {
    pointerId,
    clientX,
    clientY,
    button: 0,
    cancelable: true,
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
    get prevented() { return prevented; },
    get stopped() { return stopped; },
    ...extra,
  };
}

test('single press, hold, and drag never activate brush and emit throttled hint', () => {
  const { attachDoubleTapBrush } = loadBrushAndFrame();
  const canvas = makeTarget();
  const stage = makeTarget();
  let t = 1000;
  let started = 0;
  const hints = [];
  const states = [];

  attachDoubleTapBrush(canvas, {
    stage,
    now: () => t,
    onStrokeStart: () => started++,
    onBrushStateChange: active => states.push(active),
    onHint: msg => hints.push(msg),
  });

  const down = ev(1, 100, 100);
  stage.dispatch('pointerdown', down, true);
  canvas.dispatch('pointerdown', down);
  assert.equal(started, 0);
  assert.equal(down.stopped, false, 'Single tap must propagate so stage can pan/pinch');

  t += 400;
  const move1 = ev(1, 140, 100);
  canvas.dispatch('pointermove', move1);
  assert.equal(started, 0);
  assert.equal(hints.length, 1);
  assert.match(hints[0], /dos veces/i);

  const up1 = ev(1, 140, 100);
  stage.dispatch('pointerup', up1, true);
  canvas.dispatch('pointerup', up1);

  // Another drag immediately after should throttle the hint
  t += 500;
  const down2 = ev(2, 100, 100);
  stage.dispatch('pointerdown', down2, true);
  canvas.dispatch('pointerdown', down2);
  canvas.dispatch('pointermove', ev(2, 150, 100));
  assert.equal(started, 0);
  assert.equal(hints.length, 1);
  assert.deepEqual(states, []);
});

test('rapid double-tap-and-hold activates painting continuously until pointerup', () => {
  const { attachDoubleTapBrush } = loadBrushAndFrame();
  const canvas = makeTarget();
  const stage = makeTarget();
  let t = 1000;
  const events = [];
  const states = [];

  const ctrl = attachDoubleTapBrush(canvas, {
    stage,
    now: () => t,
    onStrokeStart: e => events.push(['start', e.clientX, e.clientY]),
    onStrokeMove: e => events.push(['move', e.clientX, e.clientY]),
    onStrokeEnd: () => events.push(['end']),
    onBrushStateChange: active => states.push(active),
  });

  // Tap 1
  const d1 = ev(1, 100, 100);
  stage.dispatch('pointerdown', d1, true);
  canvas.dispatch('pointerdown', d1);
  t += 120;
  const u1 = ev(1, 104, 102);
  stage.dispatch('pointerup', u1, true);
  canvas.dispatch('pointerup', u1);
  assert.equal(events.length, 0);
  assert.equal(ctrl.isPainting(), false);

  // Tap 2 (within window and distance) held down
  t += 180;
  const d2 = ev(2, 110, 108);
  stage.dispatch('pointerdown', d2, true);
  canvas.dispatch('pointerdown', d2);
  assert.equal(ctrl.isPainting(), true);
  assert.equal(d2.stopped, true);
  assert.equal(d2.prevented, true);
  assert.deepEqual(events[0], ['start', 110, 108]);
  assert.deepEqual(states, [true]);

  // Move with painting pointer
  const m1 = ev(2, 150, 160);
  canvas.dispatch('pointermove', m1);
  assert.equal(m1.stopped, true);
  // Stray second finger ignored while painting
  canvas.dispatch('pointermove', ev(3, 300, 300));
  assert.equal(events.length, 2);

  // Release
  const u2 = ev(2, 150, 160);
  stage.dispatch('pointerup', u2, true);
  canvas.dispatch('pointerup', u2);
  assert.equal(ctrl.isPainting(), false);
  assert.deepEqual(events.at(-1), ['end']);
  assert.deepEqual(states, [true, false]);
});

test('slow or distant second tap is rejected; second finger cancels pending tap', () => {
  const { attachDoubleTapBrush } = loadBrushAndFrame();
  const canvas = makeTarget();
  const stage = makeTarget();
  let t = 1000;
  let started = 0;

  attachDoubleTapBrush(canvas, {
    stage,
    now: () => t,
    onStrokeStart: () => started++,
  });

  // Slow second tap (> 380ms)
  stage.dispatch('pointerdown', ev(1, 50, 50), true);
  canvas.dispatch('pointerdown', ev(1, 50, 50));
  t += 80;
  stage.dispatch('pointerup', ev(1, 50, 50), true);
  canvas.dispatch('pointerup', ev(1, 50, 50));
  t += 500;
  stage.dispatch('pointerdown', ev(2, 50, 50), true);
  canvas.dispatch('pointerdown', ev(2, 50, 50));
  assert.equal(started, 0);

  // Distant second tap (> 36px)
  t += 80;
  stage.dispatch('pointerup', ev(2, 50, 50), true);
  canvas.dispatch('pointerup', ev(2, 50, 50));
  t += 100;
  stage.dispatch('pointerdown', ev(3, 120, 120), true);
  canvas.dispatch('pointerdown', ev(3, 120, 120));
  assert.equal(started, 0);

  // Second finger down cancels tap detection cleanly
  t += 50;
  stage.dispatch('pointerdown', ev(4, 200, 200), true);
  stage.dispatch('pointerup', ev(4, 200, 200), true);
  stage.dispatch('pointerup', ev(3, 120, 120), true);
  canvas.dispatch('pointerup', ev(3, 120, 120));
  t += 100;
  stage.dispatch('pointerdown', ev(5, 120, 120), true);
  canvas.dispatch('pointerdown', ev(5, 120, 120));
  assert.equal(started, 0);
});

test('point mode fires onSingleTap on clean tap and ignores drags', () => {
  const { attachDoubleTapBrush } = loadBrushAndFrame();
  const canvas = makeTarget();
  const stage = makeTarget();
  const taps = [];
  attachDoubleTapBrush(canvas, {
    stage,
    isBrushMode: () => false,
    onSingleTap: e => taps.push([e.clientX, e.clientY]),
  });

  // Clean tap
  stage.dispatch('pointerdown', ev(1, 40, 60), true);
  canvas.dispatch('pointerdown', ev(1, 40, 60));
  stage.dispatch('pointerup', ev(1, 43, 62), true);
  canvas.dispatch('pointerup', ev(1, 43, 62));
  assert.deepEqual(taps, [[43, 62]]);

  // Drag (>10px)
  stage.dispatch('pointerdown', ev(2, 40, 60), true);
  canvas.dispatch('pointerdown', ev(2, 40, 60));
  canvas.dispatch('pointermove', ev(2, 70, 60));
  stage.dispatch('pointerup', ev(2, 70, 60), true);
  canvas.dispatch('pointerup', ev(2, 70, 60));
  assert.equal(taps.length, 1);
});

test('frameToSourcePoint inverts drawFramedImage geometry including crop and rotation', () => {
  const { frameToSourcePoint } = loadBrushAndFrame();
  const width = 800;
  const height = 600;
  const box = { x: 120, y: -40, width: 500, height: 420, rotation: 27.5 };
  for (const [u, v] of [[0.5, 0.5], [0.2, 0.3], [0.8, 0.75]]) {
    const [su, sv] = frameToSourcePoint(u, v, box, width, height);
    // Forward transform of (su*width, sv*height) matches applyFrameTransform/drawFramedImage
    const dx = su * width - width / 2;
    const dy = sv * height - height / 2;
    const rad = (box.rotation * Math.PI) / 180;
    const fx = Math.cos(rad) * dx - Math.sin(rad) * dy + width / 2 - box.x;
    const fy = Math.sin(rad) * dx + Math.cos(rad) * dy + height / 2 - box.y;
    assert.ok(Math.abs(fx / box.width - u) < 1e-9, `u mismatch: ${fx / box.width} vs ${u}`);
    assert.ok(Math.abs(fy / box.height - v) < 1e-9, `v mismatch: ${fy / box.height} vs ${v}`);
  }
});
