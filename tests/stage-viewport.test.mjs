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

function makeEmitter() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) || []).filter(item => item !== fn));
    },
    emit(type, event = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
  };
}

function loadViewportModule() {
  const ctx = vm.createContext({
    Math,
    Number,
    Map,
    Boolean,
    Array,
    Date,
    globalThis: null,
  });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync('stage-viewport.js', 'utf8'), ctx);
  return ctx;
}

test('pointer released on window outside stage or on blur clears stale pointers', () => {
  const { installStageViewport } = loadViewportModule();
  const stage = makeStage();
  const wrap = { offsetWidth: 400, offsetHeight: 400, style: {} };
  const win = makeEmitter();
  const doc = { ...makeEmitter(), hidden: false };
  const vp = installStageViewport(stage, wrap, { win, doc });

  // Finger starts on stage, drags onto dock bar, and releases on window
  stage.emit('pointerdown', makeEvent(10, 150, 300));
  assert.equal(vp.getPointerCount(), 1);
  win.emit('pointerup', makeEvent(10, 150, 700));
  assert.equal(vp.getPointerCount(), 0);

  // Subsequent single finger must NOT trigger a phantom 2-finger pinch
  stage.emit('pointerdown', makeEvent(11, 200, 300));
  stage.emit('pointermove', makeEvent(11, 320, 300));
  assert.equal(vp.getState().zoom, 1);

  // Window blur clears lingering pointers
  assert.equal(vp.getPointerCount(), 1);
  win.emit('blur');
  assert.equal(vp.getPointerCount(), 0);

  // Visibility hidden clears lingering pointers
  stage.emit('pointerdown', makeEvent(12, 200, 300));
  assert.equal(vp.getPointerCount(), 1);
  doc.hidden = true;
  doc.emit('visibilitychange');
  assert.equal(vp.getPointerCount(), 0);

  vp.destroy();
});

test('installViewportGuard blocks cross-boundary pinch, gestures, resets outer scroll, and fits visualViewport zoom', () => {
  const { installViewportGuard } = loadViewportModule();
  const stageTarget = { id: 'stage-inner' };
  const dockTarget = { id: 'dock-btn' };
  const stage = { contains: t => t === stageTarget };
  const meta = {
    content: 'width=device-width,initial-scale=1,maximum-scale=1,minimum-scale=1,user-scalable=no,viewport-fit=cover',
    getAttribute(name) { return name === 'content' ? this.content : null; },
    setAttribute(name, val) { if (name === 'content') this.content = val; },
  };
  const docEl = { scrollLeft: 45, scrollTop: 30, dataset: {} };
  const body = { scrollLeft: 12, scrollTop: 8 };
  const editor = { scrollLeft: 20, scrollTop: 10, style: {} };
  const workspaceBody = { scrollLeft: 15, scrollTop: 5 };
  const tools = { scrollLeft: 10, scrollTop: 4 };
  const dockBar = { scrollLeft: 5, scrollTop: 2 };
  const panels = { scrollLeft: 18, scrollTop: 120 };
  const header = { scrollLeft: 3, scrollTop: 1 };

  const vv = { ...makeEmitter(), scale: 1, offsetLeft: 0, offsetTop: 0, width: 390, height: 844 };
  const scrolledTo = [];
  const win = {
    ...makeEmitter(),
    visualViewport: vv,
    scrollX: 22,
    scrollY: 14,
    scrollTo(x, y) { scrolledTo.push([x, y]); this.scrollX = x; this.scrollY = y; },
  };
  const doc = {
    ...makeEmitter(),
    documentElement: docEl,
    body,
    querySelector: sel => (sel === 'meta[name="viewport"]' ? meta : null),
  };

  let layoutCalls = 0;
  const guard = installViewportGuard({
    stage,
    editor,
    workspaceBody,
    tools,
    dockBar,
    panels,
    header,
    onLayoutChange: () => { layoutCalls++; },
    win,
    doc,
  });

  // Outer containers reset, panels.scrollTop preserved, panels.scrollLeft zeroed
  assert.deepEqual(scrolledTo, [[0, 0]]);
  assert.equal(docEl.scrollLeft, 0);
  assert.equal(docEl.scrollTop, 0);
  assert.equal(body.scrollLeft, 0);
  assert.equal(editor.scrollLeft, 0);
  assert.equal(workspaceBody.scrollLeft, 0);
  assert.equal(tools.scrollLeft, 0);
  assert.equal(dockBar.scrollLeft, 0);
  assert.equal(header.scrollLeft, 0);
  assert.equal(panels.scrollLeft, 0);
  assert.equal(panels.scrollTop, 120);
  assert.equal(layoutCalls >= 1, true);

  // Touchstart with one finger on stage + one on dock bar => prevented
  let prevented = false;
  doc.emit('touchstart', {
    touches: [{ target: stageTarget }, { target: dockTarget }],
    cancelable: true,
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);

  // Touchstart with both fingers inside stage => allowed (so stage pinch still works)
  prevented = false;
  doc.emit('touchstart', {
    touches: [{ target: stageTarget }, { target: stageTarget }],
    cancelable: true,
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, false);

  // Multi-touch touchmove => prevented everywhere
  prevented = false;
  doc.emit('touchmove', {
    touches: [{ target: stageTarget }, { target: stageTarget }],
    cancelable: true,
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);

  // Safari gesturestart => prevented
  prevented = false;
  doc.emit('gesturestart', { cancelable: true, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);

  // Simulate stuck browser visualViewport zoom (>1.01) => editor fits visible rect
  vv.scale = 1.35;
  vv.offsetLeft = 40;
  vv.offsetTop = 25;
  vv.width = 290;
  vv.height = 620;
  vv.emit('resize');
  assert.equal(editor.style.left, '40px');
  assert.equal(editor.style.top, '25px');
  assert.equal(editor.style.right, 'auto');
  assert.equal(editor.style.bottom, 'auto');
  assert.equal(editor.style.width, '290px');
  assert.equal(editor.style.height, '620px');
  assert.equal(docEl.dataset.visualZoom, 'true');
  assert.match(meta.content, /maximum-scale=1/);

  // Zoom returns to 1 => inline rect cleared and flag deleted
  vv.scale = 1;
  vv.offsetLeft = 0;
  vv.offsetTop = 0;
  vv.emit('resize');
  assert.equal(editor.style.left, '');
  assert.equal(editor.style.top, '');
  assert.equal(editor.style.width, '');
  assert.equal(editor.style.height, '');
  assert.equal(docEl.dataset.visualZoom, undefined);

  guard.destroy();
});

