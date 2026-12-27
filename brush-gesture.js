// Double-tap-and-hold brush gesture controller:
// - Single tap/drag stays free for pinch-zoom & panning (or fires onSingleTap in point mode).
// - Two rapid consecutive taps on the same spot, holding the second tap down, activate painting.
function attachDoubleTapBrush(
  canvas,
  {
    stage = null,
    getExternalPointerCount = () => 0,
    getZoom = () => 1,
    isBrushMode = () => true,
    canStart = () => true,
    onStrokeStart = () => {},
    onStrokeMove = () => {},
    onStrokeEnd = () => {},
    onSingleTap = () => {},
    onBrushStateChange = () => {},
    onHint = () => {},
    maxTapDurationMs = 340,
    doubleTapWindowMs = 380,
    maxTapMovePx = 18,
    maxDoubleTapDistPx = 36,
    hintThrottleMs = 3500,
    now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  } = {},
) {
  const HINT_TEXT = 'Para pintar: tocá dos veces rápido en el mismo punto y mantené sin soltar.';
  const activePointers = new Map();
  let paintingPointerId = null;
  let lastTap = null;
  let pendingTap = null;
  let pendingPoint = null;
  let lastHintTime = -Infinity;

  function totalPointers() {
    return Math.max(activePointers.size, getExternalPointerCount());
  }

  function dist(ax, ay, bx, by) {
    return Math.hypot(bx - ax, by - ay);
  }

  function emitHint(force = false) {
    const t = now();
    if (!force && t - lastHintTime < hintThrottleMs) return;
    lastHintTime = t;
    onHint(HINT_TEXT);
  }

  function cancelPending() {
    pendingTap = null;
    pendingPoint = null;
    lastTap = null;
  }

  function finishPainting(event) {
    if (paintingPointerId === null) return;
    paintingPointerId = null;
    onBrushStateChange(false);
    onStrokeEnd(event);
  }

  function onStagePointerDown(event) {
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (paintingPointerId === null && totalPointers() >= 2) {
      cancelPending();
    }
  }

  function onStagePointerEnd(event) {
    activePointers.delete(event.pointerId);
  }

  function onPointerDown(event) {
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    // Ignore stray extra fingers while already painting.
    if (paintingPointerId !== null) return;

    // A second finger always cancels tap detection so pinch-zoom stays clean.
    if (totalPointers() >= 2) {
      cancelPending();
      return;
    }

    if (event.button !== undefined && event.button !== 0) return;
    if (!canStart(event)) return;

    const x = event.clientX;
    const y = event.clientY;
    const t = now();

    if (!isBrushMode()) {
      pendingTap = null;
      lastTap = null;
      pendingPoint = { pointerId: event.pointerId, x, y, moved: false };
      return;
    }

    if (
      lastTap &&
      t - lastTap.upTime <= doubleTapWindowMs &&
      dist(x, y, lastTap.x, lastTap.y) <= maxDoubleTapDistPx
    ) {
      lastTap = null;
      pendingTap = null;
      paintingPointerId = event.pointerId;
      if (event.cancelable !== false) event.preventDefault();
      event.stopPropagation?.();
      canvas.setPointerCapture?.(event.pointerId);
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        try {
          navigator.vibrate(15);
        } catch {}
      }
      onBrushStateChange(true);
      onStrokeStart(event);
      return;
    }

    // First tap: do NOT stopPropagation or preventDefault so stage pinch/pan still works.
    pendingTap = {
      pointerId: event.pointerId,
      x,
      y,
      downTime: t,
      moved: false,
      hinted: false,
    };
  }

  function onPointerMove(event) {
    if (activePointers.has(event.pointerId)) {
      activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }

    if (paintingPointerId !== null) {
      if (event.pointerId !== paintingPointerId) return;
      if (event.cancelable !== false) event.preventDefault();
      event.stopPropagation?.();
      onStrokeMove(event);
      return;
    }

    if (totalPointers() >= 2) {
      cancelPending();
      return;
    }

    if (pendingPoint && event.pointerId === pendingPoint.pointerId) {
      if (dist(event.clientX, event.clientY, pendingPoint.x, pendingPoint.y) > 10) {
        pendingPoint.moved = true;
      }
    }

    if (pendingTap && event.pointerId === pendingTap.pointerId) {
      if (dist(event.clientX, event.clientY, pendingTap.x, pendingTap.y) > maxTapMovePx) {
        pendingTap.moved = true;
        if (!pendingTap.hinted && isBrushMode() && getZoom() <= 1.02) {
          pendingTap.hinted = true;
          emitHint();
        }
      }
    }
  }

  function onPointerUp(event) {
    activePointers.delete(event.pointerId);

    if (paintingPointerId !== null && event.pointerId === paintingPointerId) {
      if (event.cancelable !== false) event.preventDefault();
      event.stopPropagation?.();
      finishPainting(event);
      return;
    }

    if (pendingPoint && event.pointerId === pendingPoint.pointerId) {
      const cleanTap = !pendingPoint.moved && activePointers.size === 0;
      pendingPoint = null;
      if (cleanTap && !isBrushMode() && canStart(event)) {
        onSingleTap(event);
      }
      return;
    }

    if (pendingTap && event.pointerId === pendingTap.pointerId) {
      const elapsed = now() - pendingTap.downTime;
      const cleanTap = !pendingTap.moved && elapsed <= maxTapDurationMs && activePointers.size === 0;
      const { x, y } = pendingTap;
      pendingTap = null;
      if (cleanTap) {
        lastTap = { x, y, upTime: now() };
      } else {
        lastTap = null;
      }
    }
  }

  function onPointerCancel(event) {
    activePointers.delete(event.pointerId);
    if (paintingPointerId !== null && event.pointerId === paintingPointerId) {
      finishPainting(event);
      return;
    }
    if (pendingTap && event.pointerId === pendingTap.pointerId) pendingTap = null;
    if (pendingPoint && event.pointerId === pendingPoint.pointerId) pendingPoint = null;
  }

  function onLostPointerCapture(event) {
    if (paintingPointerId !== null && (event?.pointerId === undefined || event.pointerId === paintingPointerId)) {
      finishPainting(event);
    }
  }

  function reset() {
    activePointers.clear();
    cancelPending();
    if (paintingPointerId !== null) {
      paintingPointerId = null;
      onBrushStateChange(false);
    }
  }

  function isPainting() {
    return paintingPointerId !== null;
  }

  if (stage) {
    stage.addEventListener('pointerdown', onStagePointerDown, true);
    stage.addEventListener('pointerup', onStagePointerEnd, true);
    stage.addEventListener('pointercancel', onStagePointerEnd, true);
  }
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('lostpointercapture', onLostPointerCapture);

  function destroy() {
    reset();
    if (stage) {
      stage.removeEventListener('pointerdown', onStagePointerDown, true);
      stage.removeEventListener('pointerup', onStagePointerEnd, true);
      stage.removeEventListener('pointercancel', onStagePointerEnd, true);
    }
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerCancel);
    canvas.removeEventListener('lostpointercapture', onLostPointerCapture);
  }

  return { reset, isPainting, destroy };
}

globalThis.attachDoubleTapBrush = attachDoubleTapBrush;
