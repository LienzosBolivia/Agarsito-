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
    win = typeof window !== 'undefined' ? window : null,
    doc = typeof document !== 'undefined' ? document : null,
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

  function clearPointers() {
    pointers.clear();
    panning = false;
    pinching = false;
    panStart = null;
    pinchStart = null;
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
    clearPointers();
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
    if (!pointers.has(event.pointerId)) return;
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

  function onVisibilityChange() {
    if (doc?.hidden) clearPointers();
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
  win?.addEventListener?.('pointerup', onPointerEnd);
  win?.addEventListener?.('pointercancel', onPointerEnd);
  win?.addEventListener?.('blur', clearPointers);
  doc?.addEventListener?.('visibilitychange', onVisibilityChange);

  applyTransform();

  function destroy() {
    stage.removeEventListener('pointerdown', onPointerDown);
    stage.removeEventListener('pointermove', onPointerMove);
    stage.removeEventListener('pointerup', onPointerEnd);
    stage.removeEventListener('pointercancel', onPointerEnd);
    stage.removeEventListener('wheel', onWheel);
    win?.removeEventListener?.('pointerup', onPointerEnd);
    win?.removeEventListener?.('pointercancel', onPointerEnd);
    win?.removeEventListener?.('blur', clearPointers);
    doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
    clearPointers();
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

// Guards the editor shell against native browser page pinch-zoom and stray container scroll.
function installViewportGuard({
  stage = null,
  editor = null,
  workspaceBody = null,
  tools = null,
  dockBar = null,
  panels = null,
  header = null,
  onLayoutChange = () => {},
  win = typeof window !== 'undefined' ? window : null,
  doc = typeof document !== 'undefined' ? document : null,
} = {}) {
  let lastMetaSnap = -Infinity;
  let focusTimer = null;
  let metaRestoreTimer = null;
  const fixedScrollTargets = [
    doc?.documentElement,
    doc?.body,
    editor,
    workspaceBody,
    tools,
    dockBar,
    header,
  ];
  const getNow = () => (typeof Date !== 'undefined' ? Date.now() : 0);
  const schedule = (fn, ms = 0) => {
    if (typeof win?.setTimeout === 'function') return win.setTimeout(fn, ms);
    if (typeof setTimeout === 'function') return setTimeout(fn, ms);
    fn();
    return null;
  };
  const cancelSchedule = id => {
    if (id == null) return;
    if (typeof win?.clearTimeout === 'function') win.clearTimeout(id);
    else if (typeof clearTimeout === 'function') clearTimeout(id);
  };
  const scheduleFrame = fn => {
    if (typeof win?.requestAnimationFrame === 'function') return win.requestAnimationFrame(fn);
    if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(fn);
    return schedule(fn, 0);
  };

  function resetLayoutScroll() {
    if (win && (win.scrollX || win.scrollY)) {
      win.scrollTo?.(0, 0);
    }
    for (const el of fixedScrollTargets) {
      if (!el) continue;
      if (el.scrollLeft) el.scrollLeft = 0;
      if (el.scrollTop) el.scrollTop = 0;
    }
    // Keep vertical scroll inside panels and horizontal scroll inside tabs intact.
    if (panels && panels.scrollLeft) panels.scrollLeft = 0;
  }

  function snapViewportMeta() {
    const now = getNow();
    if (now - lastMetaSnap < 400) return;
    const meta = doc?.querySelector?.('meta[name="viewport"]');
    if (!meta?.getAttribute || !meta?.setAttribute) return;
    lastMetaSnap = now;
    const original = meta.getAttribute('content') || 'width=device-width,initial-scale=1,maximum-scale=1,minimum-scale=1,user-scalable=no,viewport-fit=cover';
    const bumped = /maximum-scale\s*=/.test(original)
      ? original.replace(/maximum-scale\s*=\s*[^,\s]+/, 'maximum-scale=1.001')
      : original + ',maximum-scale=1.001';
    const restored = /maximum-scale\s*=/.test(original)
      ? original.replace(/maximum-scale\s*=\s*[^,\s]+/, 'maximum-scale=1')
      : original + ',maximum-scale=1';
    meta.setAttribute('content', bumped);
    cancelSchedule(metaRestoreTimer);
    scheduleFrame(() => {
      metaRestoreTimer = schedule(() => {
        meta.setAttribute('content', restored);
      }, 0);
    });
  }

  function clearEditorRect() {
    if (!editor?.style) return;
    editor.style.left = '';
    editor.style.top = '';
    editor.style.right = '';
    editor.style.bottom = '';
    editor.style.width = '';
    editor.style.height = '';
  }

  function syncVisualViewport() {
    resetLayoutScroll();
    const vv = win?.visualViewport;
    if (vv && Number.isFinite(vv.scale) && vv.scale > 1.01) {
      snapViewportMeta();
      if (editor?.style) {
        editor.style.left = `${Math.max(0, Number(vv.offsetLeft) || 0)}px`;
        editor.style.top = `${Math.max(0, Number(vv.offsetTop) || 0)}px`;
        editor.style.right = 'auto';
        editor.style.bottom = 'auto';
        editor.style.width = `${Math.max(160, Number(vv.width) || 0)}px`;
        editor.style.height = `${Math.max(160, Number(vv.height) || 0)}px`;
      }
      if (doc?.documentElement?.dataset) {
        doc.documentElement.dataset.visualZoom = 'true';
      }
    } else {
      clearEditorRect();
      if (doc?.documentElement?.dataset) {
        delete doc.documentElement.dataset.visualZoom;
      }
    }
    onLayoutChange();
  }

  function allTouchesInStage(touches) {
    if (!stage?.contains || !touches) return false;
    const list = Array.from(touches);
    return list.length > 0 && list.every(touch => stage.contains(touch.target));
  }

  function onTouchStart(event) {
    if (event.touches?.length >= 2 && !allTouchesInStage(event.touches)) {
      if (event.cancelable !== false) event.preventDefault();
    }
  }

  function onTouchMove(event) {
    if (event.touches?.length >= 2) {
      if (event.cancelable !== false) event.preventDefault();
    }
  }

  function onGesture(event) {
    if (event.cancelable !== false) event.preventDefault();
  }

  function onFocusOut() {
    cancelSchedule(focusTimer);
    focusTimer = schedule(syncVisualViewport, 60);
  }

  const vv = win?.visualViewport;
  doc?.addEventListener?.('touchstart', onTouchStart, { passive: false });
  doc?.addEventListener?.('touchmove', onTouchMove, { passive: false });
  doc?.addEventListener?.('gesturestart', onGesture, { passive: false });
  doc?.addEventListener?.('gesturechange', onGesture, { passive: false });
  doc?.addEventListener?.('gestureend', onGesture, { passive: false });
  doc?.addEventListener?.('focusout', onFocusOut);
  win?.addEventListener?.('scroll', syncVisualViewport, { passive: true });
  win?.addEventListener?.('resize', syncVisualViewport);
  win?.addEventListener?.('orientationchange', syncVisualViewport);
  vv?.addEventListener?.('resize', syncVisualViewport);
  vv?.addEventListener?.('scroll', syncVisualViewport);

  syncVisualViewport();

  function destroy() {
    cancelSchedule(focusTimer);
    cancelSchedule(metaRestoreTimer);
    doc?.removeEventListener?.('touchstart', onTouchStart);
    doc?.removeEventListener?.('touchmove', onTouchMove);
    doc?.removeEventListener?.('gesturestart', onGesture);
    doc?.removeEventListener?.('gesturechange', onGesture);
    doc?.removeEventListener?.('gestureend', onGesture);
    doc?.removeEventListener?.('focusout', onFocusOut);
    win?.removeEventListener?.('scroll', syncVisualViewport);
    win?.removeEventListener?.('resize', syncVisualViewport);
    win?.removeEventListener?.('orientationchange', syncVisualViewport);
    vv?.removeEventListener?.('resize', syncVisualViewport);
    vv?.removeEventListener?.('scroll', syncVisualViewport);
    clearEditorRect();
    if (doc?.documentElement?.dataset) {
      delete doc.documentElement.dataset.visualZoom;
    }
  }

  return {
    resetLayoutScroll,
    syncVisualViewport,
    destroy,
  };
}

globalThis.installStageViewport = installStageViewport;
globalThis.installViewportGuard = installViewportGuard;
