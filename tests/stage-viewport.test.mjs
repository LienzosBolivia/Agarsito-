import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadViewport() {
  const ctx = vm.createContext({
    Math,
    Number,
    Map,
    Boolean,
    globalThis: null,
  });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync('stage-viewport.js', 'utf8'), ctx);
  return ctx.installStageViewport;
}

function makeStage() {
  const listeners = new Map();
  return {
    clientWidth: 400,
    clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 600 }),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) || []).filter(item => item !== fn));
    },
    emit(type, event) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
  };
}

function makeEvent(pointerId, clientX, clientY, extra = {}) {
  return {
    pointerId,
    clientX,
    clientY,
    cancelable: true,
    preventDefault() {},
    target: { closest: () => null },
    ...extra,
  };
}

test('two-finger pinch zooms around midpoint and single-finger pans when zoomed', () => {
  const installStageViewport = loadViewport();
  const stage = makeStage();
  const wrap = { offsetWidth: 400, offsetHeight: 400, style: {} };
  const zooms = [];
  const vp = installStageViewport(stage, wrap, { onZoomChange: z => zooms.push(z) });

  stage.emit('pointerdown', makeEvent(1, 150, 300));
  stage.emit('pointerdown', makeEvent(2, 250, 300));
  // Spread fingers from 100px to 200px => ~2x zoom
  stage.emit('pointermove', makeEvent(1, 100, 300));
  stage.emit('pointermove', makeEvent(2, 300, 300));

  const state = vp.getState();
  assert.ok(Math.abs(state.zoom - 2) < 1e-3, `Expected zoom ~2, got ${state.zoom}`);
  assert.ok(zooms.some(z => z > 1.9));
  assert.match(wrap.style.transform, /scale\(2\.0000\)/);

  // Release both fingers, then pan with 1 finger
  stage.emit('pointerup', makeEvent(1, 100, 300));
  stage.emit('pointerup', makeEvent(2, 300, 300));
  stage.emit('pointerdown', makeEvent(3, 200, 300));
  stage.emit('pointermove', makeEvent(3, 260, 340));
  const panned = vp.getState();
  assert.ok(panned.tx > 40, `Expected positive pan tx, got ${panned.tx}`);
  assert.ok(panned.ty > 20, `Expected positive pan ty, got ${panned.ty}`);

  vp.reset();
  assert.deepEqual({ ...vp.getState() }, { zoom: 1, tx: 0, ty: 0 });
});

test('setBrushActive(true) blocks pinch and wheel zoom while brush owns gesture', () => {
  const installStageViewport = loadViewport();
  const stage = makeStage();
  const wrap = { offsetWidth: 400, offsetHeight: 400, style: {} };
  const vp = installStageViewport(stage, wrap);

  vp.setBrushActive(true);
  stage.emit('pointerdown', makeEvent(1, 150, 300));
  stage.emit('pointerdown', makeEvent(2, 250, 300));
  stage.emit('pointermove', makeEvent(2, 380, 300));
  stage.emit('wheel', { deltaY: -400, clientX: 200, clientY: 300, cancelable: true, preventDefault() {}, target: { closest: () => null } });
  assert.equal(vp.getState().zoom, 1);

  vp.setBrushActive(false);
  stage.emit('wheel', { deltaY: -300, clientX: 200, clientY: 300, cancelable: true, preventDefault() {}, target: { closest: () => null } });
  assert.ok(vp.getState().zoom > 1.5);
});
