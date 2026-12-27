// Linear RGBA interpolation and interactive before/after split curtain rendering.
function blendRgbaBuffers(beforeData, afterData, alpha, outData) {
  const t = Math.max(0, Math.min(1, Number(alpha)));
  const inv = 1 - t;
  const len = Math.min(beforeData.length, afterData.length, outData.length);
  for (let i = 0; i < len; i++) {
    const v = Math.round(beforeData[i] * inv + afterData[i] * t);
    outData[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return outData;
}

function getSourceDimensions(source) {
  return {
    width: source?.naturalWidth || source?.videoWidth || source?.width || 0,
    height: source?.naturalHeight || source?.videoHeight || source?.height || 0,
  };
}

function makeScratchCanvas(width, height) {
  const c = typeof document !== 'undefined'
    ? document.createElement('canvas')
    : new OffscreenCanvas(width, height);
  c.width = width;
  c.height = height;
  return c;
}

function renderSplitInterpolationCanvas(targetCanvas, beforeSource, afterSource, options = {}) {
  const {
    alpha = 1,
    split = 0.5,
    showSplit = true,
    box = null,
    frameReference = null,
    maxSide = 1600,
  } = options;

  const afterDims = getSourceDimensions(afterSource);
  const beforeDims = getSourceDimensions(beforeSource);
  if (!afterDims.width || !afterDims.height) return false;

  const baseW = box ? box.width : afterDims.width;
  const baseH = box ? box.height : afterDims.height;
  const scale = Math.min(1, maxSide / Math.max(1, baseW, baseH));
  const width = Math.max(1, Math.round(baseW * scale));
  const height = Math.max(1, Math.round(baseH * scale));

  targetCanvas.width = width;
  targetCanvas.height = height;
  const outCtx = targetCanvas.getContext('2d');
  outCtx.clearRect(0, 0, width, height);

  if (!beforeDims.width || !beforeDims.height) {
    if (box && typeof globalThis.drawFramedImage === 'function') {
      globalThis.drawFramedImage(outCtx, afterSource, box, width, height, frameReference || afterDims);
    } else {
      outCtx.imageSmoothingQuality = 'high';
      outCtx.drawImage(afterSource, 0, 0, width, height);
    }
    return true;
  }

  const beforeCanvas = makeScratchCanvas(width, height);
  const afterCanvas = makeScratchCanvas(width, height);
  const beforeCtx = beforeCanvas.getContext('2d', { willReadFrequently: true });
  const afterCtx = afterCanvas.getContext('2d', { willReadFrequently: true });
  beforeCtx.imageSmoothingQuality = 'high';
  afterCtx.imageSmoothingQuality = 'high';

  if (box && typeof globalThis.drawFramedImage === 'function') {
    const ref = frameReference || afterDims;
    globalThis.drawFramedImage(beforeCtx, beforeSource, box, width, height, ref);
    globalThis.drawFramedImage(afterCtx, afterSource, box, width, height, ref);
  } else {
    beforeCtx.drawImage(beforeSource, 0, 0, width, height);
    afterCtx.drawImage(afterSource, 0, 0, width, height);
  }

  const beforeImg = beforeCtx.getImageData(0, 0, width, height);
  const afterImg = afterCtx.getImageData(0, 0, width, height);
  const outImg = outCtx.createImageData(width, height);
  const b = beforeImg.data;
  const a = afterImg.data;
  const o = outImg.data;

  blendRgbaBuffers(b, a, alpha, o);

  if (showSplit) {
    const splitX = Math.max(0, Math.min(width, Math.round(width * Math.max(0, Math.min(1, Number(split))))));
    for (let y = 0; y < height; y++) {
      const rowOffset = y * width * 4;
      const copyEnd = rowOffset + splitX * 4;
      if (copyEnd > rowOffset) o.set(b.subarray(rowOffset, copyEnd), rowOffset);
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  beforeCanvas.width = beforeCanvas.height = 1;
  afterCanvas.width = afterCanvas.height = 1;
  return true;
}

function canvasToPngBlob(canvas) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/png' });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(Error('No se pudo exportar la mezcla en PNG.'));
    }, 'image/png');
  });
}

async function blendBlobsToPng(beforeBlob, afterBlob, alpha) {
  if (!afterBlob) throw Error('Falta la imagen editada para interpolar.');
  if (!beforeBlob) return afterBlob;

  const t = Math.max(0, Math.min(1, Number(alpha)));
  if (t >= 1) return afterBlob;
  if (t <= 0) return beforeBlob;

  const beforeBitmap = await createImageBitmap(beforeBlob);
  let afterBitmap;
  try {
    afterBitmap = await createImageBitmap(afterBlob);
    const width = afterBitmap.width;
    const height = afterBitmap.height;
    if (width * height > 64000000 || Math.max(width, height) > 16384) {
      throw Error('La imagen supera el límite de 64 MP o 16384 px por lado para interpolar.');
    }

    const outCanvas = makeScratchCanvas(width, height);
    const outCtx = outCanvas.getContext('2d');

    if (width * height > 4000000) {
      // Strip-by-strip blending keeps peak RAM low on iOS devices.
      const stripH = 256;
      const beforeStrip = makeScratchCanvas(width, stripH);
      const afterStrip = makeScratchCanvas(width, stripH);
      const bCtx = beforeStrip.getContext('2d', { willReadFrequently: true });
      const aCtx = afterStrip.getContext('2d', { willReadFrequently: true });
      bCtx.imageSmoothingQuality = 'high';
      aCtx.imageSmoothingQuality = 'high';
      const scaleY = beforeBitmap.height / height;

      for (let y = 0; y < height; y += stripH) {
        const rows = Math.min(stripH, height - y);
        if (beforeStrip.height !== rows) beforeStrip.height = rows;
        if (afterStrip.height !== rows) afterStrip.height = rows;
        bCtx.clearRect(0, 0, width, rows);
        aCtx.clearRect(0, 0, width, rows);
        bCtx.drawImage(beforeBitmap, 0, y * scaleY, beforeBitmap.width, rows * scaleY, 0, 0, width, rows);
        aCtx.drawImage(afterBitmap, 0, y, width, rows, 0, 0, width, rows);
        const bData = bCtx.getImageData(0, 0, width, rows).data;
        const aData = aCtx.getImageData(0, 0, width, rows).data;
        const outImg = outCtx.createImageData(width, rows);
        blendRgbaBuffers(bData, aData, t, outImg.data);
        outCtx.putImageData(outImg, 0, y);
      }
      beforeStrip.width = beforeStrip.height = 1;
      afterStrip.width = afterStrip.height = 1;
    } else {
      const beforeCanvas = makeScratchCanvas(width, height);
      const afterCanvas = makeScratchCanvas(width, height);
      const bCtx = beforeCanvas.getContext('2d', { willReadFrequently: true });
      const aCtx = afterCanvas.getContext('2d', { willReadFrequently: true });
      bCtx.imageSmoothingQuality = 'high';
      aCtx.imageSmoothingQuality = 'high';
      bCtx.drawImage(beforeBitmap, 0, 0, width, height);
      aCtx.drawImage(afterBitmap, 0, 0, width, height);
      const bData = bCtx.getImageData(0, 0, width, height).data;
      const aData = aCtx.getImageData(0, 0, width, height).data;
      const outImg = outCtx.createImageData(width, height);
      blendRgbaBuffers(bData, aData, t, outImg.data);
      outCtx.putImageData(outImg, 0, 0);
      beforeCanvas.width = beforeCanvas.height = 1;
      afterCanvas.width = afterCanvas.height = 1;
    }

    const blob = await canvasToPngBlob(outCanvas);
    outCanvas.width = outCanvas.height = 1;
    return blob;
  } finally {
    beforeBitmap?.close?.();
    afterBitmap?.close?.();
  }
}

globalThis.blendRgbaBuffers = blendRgbaBuffers;
globalThis.renderSplitInterpolationCanvas = renderSplitInterpolationCanvas;
globalThis.blendBlobsToPng = blendBlobsToPng;
