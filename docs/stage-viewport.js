// Pinch-zoom, wheel zoom, and 1-finger pan controller for the unified editor stage.
// Works on pointer events so touch, mouse, and trackpad share one transform model.
function installStageViewport(
  stage,
  canvasWrap,
  {
    onZoomChange = () => {},
    canInteract = () => true,
    minZoom = 1,
    maxZoom = 8,
  } = {},
) {
  const HUD_SELECTOR =
    '.stage-hud, .stage-status-pill, .stage-before-badge, button, input, select, a, label';
  const pointers = new Map();
  let zoom = 1;
  let tx = 0;
  let ty = 0;
  let brushActive = false;
  let panning = false;
  let pinching = false;
  let panStart = null;
  let pinchStart = null;
  let lastReportedZoom = 1;

  function isHudTarget(target) {
    return Boolean(target?.closest?.(HUD_SELECTOR));
  }

  function applyTransform() {
    if (canvasWrap?.style) {
      canvasWrap.style.transformOrigin = 'center center';
      canvasWrap.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${zoom.toFixed(4)})`;
    }
    if (Math.abs(zoom - lastReportedZoom) > 1e-4) {
      lastReportedZoom = zoom;
      onZoomChange(zoom, { zoom, tx, ty });
    }
  }

  function getBounds() {
    const sw = stage?.clientWidth || 0;
    const sh = stage?.clientHeight || 0;
    const ww = canvasWrap?.offsetWidth || 0;
    const wh = canvasWrap?.offsetHeight || 0;
    return { sw, sh, ww, wh };
  }

  function stageCenter() {
    const rect = stage?.getBoundingClientRect?.();
    if (!rect) return { cx: 0, cy: 0 };
    return { cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 };
  }

  function clamp() {
    zoom = Math.max(minZoom, Math.min(maxZoom, Number.isFinite(zoom) ? zoom : 1));
    if (zoom <= 1.001) {
      zoom = 1;
      tx = 0;
      ty = 0;
      applyTransform();
      return getState();
    }
    const { sw, sh, ww, wh } = getBounds();
    const maxTx = sw && ww ? Math.max(0, (ww * zoom - sw) / 2 + 40) : Math.max(0, (sw * (zoom - 1)) / 2 + 40);
    const maxTy = sh && wh ? Math.max(0, (wh * zoom - sh) / 2 + 40) : Math.max(0, (sh * (zoom - 1)) / 2 + 40);
    tx = Math.max(-maxTx, Math.min(maxTx, tx));
    ty = Math.max(-maxTy, Math.min(maxTy, ty));
    applyTransform();
    return getState();
  }

  function getState() {
    return { zoom, tx, ty };
  }

  function setZoom(nextZoom, anchorX, anchorY) {
    const z0 = zoom;
    const z1 = Math.max(minZoom, Math.min(maxZoom, Number.isFinite(nextZoom) ? nextZoom : 1));
    if (anchorX != null && anchorY != null && z0 > 0) {
      const { cx, cy } = stageCenter();
      const ratio = z1 / z0;
      tx = (anchorX - cx) - (anchorX - cx - tx) * ratio;
      ty = (anchorY - cy) - (anchorY - cy - ty) * ratio;
    }
    zoom = z1;
    return clamp();
  }

  function reset() {
    zoom = 1;
    tx = 0;
    ty = 0;
    panning = false;
    pinching = false;
    panStart = null;
    pinchStart = null;
    applyTransform();
    return getState();
  }

  function setBrushActive(active) {
    brushActive = Boolean(active);
    if (brushActive) {
      panning = false;
      pinching = false;
      panStart = null;
      pinchStart = null;
    }
  }

  function getPointerCount() {
    return pointers.size;
  }

  function isGestureActive() {
    return panning || pinching;
  }

  function getTwoPointers() {
    const it = pointers.values();
    const a = it.next().value;
    const b = it.next().value;
    if (!a || !b) return null;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const dist = Math.max(8, Math.hypot(b.x - a.x, b.y - a.y));
    return { mx, my, dist };
  }

  function onPointerDown(event) {
    if (isHudTarget(event.target)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (brushActive || !canInteract()) return;

    if (pointers.size === 2) {
      const pair = getTwoPointers();
      if (pair) {
        pinching = true;
        panning = false;
        panStart = null;
        pinchStart = { ...pair, zoom, tx, ty };
        if (event.cancelable !== false) event.preventDefault();
      }
      return;
    }

    if (pointers.size === 1 && zoom > 1.01) {
      panStart = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        tx,
        ty,
        moved: false,
      };
    }
  }

  function onPointerMove(event) {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (brushActive || !canInteract()) {
      panning = false;
      pinching = false;
      return;
    }

    if (pinching && pointers.size >= 2 && pinchStart) {
      const pair = getTwoPointers();
      if (!pair) return;
      if (event.cancelable !== false) event.preventDefault();
      const { cx, cy } = stageCenter();
      const z1 = Math.max(minZoom, Math.min(maxZoom, pinchStart.zoom * (pair.dist / pinchStart.dist)));
      const ratio = z1 / pinchStart.zoom;
      zoom = z1;
      tx = (pair.mx - cx) - (pinchStart.mx - cx - pinchStart.tx) * ratio;
      ty = (pair.my - cy) - (pinchStart.my - cy - pinchStart.ty) * ratio;
      clamp();
      return;
    }

    if (panStart && event.pointerId === panStart.pointerId && pointers.size === 1) {
      const dx = event.clientX - panStart.x;
      const dy = event.clientY - panStart.y;
      if (!panStart.moved && Math.hypot(dx, dy) > 5) {
        panStart.moved = true;
        panning = true;
      }
      if (panning) {
        if (event.cancelable !== false) event.preventDefault();
        tx = panStart.tx + dx;
        ty = panStart.ty + dy;
        clamp();
      }
    }
  }

  function onPointerEnd(event) {
    pointers.delete(event.pointerId);
    if (pinching && pointers.size < 2) {
      pinching = false;
      pinchStart = null;
      if (pointers.size === 1 && zoom > 1.01) {
        const [id, pt] = pointers.entries().next().value;
        panStart = { pointerId: id, x: pt.x, y: pt.y, tx, ty, moved: false };
      } else {
        panStart = null;
      }
    }
    if (panStart && event.pointerId === panStart.pointerId) {
      panStart = null;
      panning = false;
    }
  }

  function onWheel(event) {
    if (isHudTarget(event.target) || brushActive || !canInteract()) return;
    if (event.cancelable !== false) event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.0022);
    setZoom(zoom * factor, event.clientX, event.clientY);
  }

  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerEnd);
  stage.addEventListener('pointercancel', onPointerEnd);
  stage.addEventListener('wheel', onWheel, { passive: false });

  applyTransform();

  function destroy() {
    stage.removeEventListener('pointerdown', onPointerDown);
    stage.removeEventListener('pointermove', onPointerMove);
    stage.removeEventListener('pointerup', onPointerEnd);
    stage.removeEventListener('pointercancel', onPointerEnd);
    stage.removeEventListener('wheel', onWheel);
    pointers.clear();
  }

  return {
    getState,
    setZoom,
    reset,
    clamp,
    setBrushActive,
    getPointerCount,
    isGestureActive,
    destroy,
  };
}

globalThis.installStageViewport = installStageViewport;
