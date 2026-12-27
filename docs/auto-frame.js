// Automatic portrait framing: analyzes a subject alpha mask (optionally rotated)
// to center the head horizontally with equal side margins and keep clean headroom above.
function percentileSorted(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.round((sorted.length - 1) * p)));
  return sorted[idx];
}

function analyzeSubjectMask(alphaBytes, maskWidth, maskHeight, options = {}) {
  const {
    imageWidth = maskWidth,
    imageHeight = maskHeight,
    rotationDeg = 0,
    threshold = 128,
  } = options;

  if (!alphaBytes || !maskWidth || !maskHeight || !imageWidth || !imageHeight) return null;

  const total = maskWidth * maskHeight;
  let activeThreshold = threshold;
  let fgCount = 0;
  for (let i = 0; i < total; i++) {
    if (alphaBytes[i] >= activeThreshold) fgCount++;
  }
  // Fallback for soft masks whose core never crosses 128.
  if (fgCount < total * 0.005) {
    activeThreshold = 64;
    fgCount = 0;
    for (let i = 0; i < total; i++) {
      if (alphaBytes[i] >= activeThreshold) fgCount++;
    }
  }
  if (!fgCount) return null;

  const angle = ((Number(rotationDeg) || 0) % 360) * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const hasRotation = Math.abs(angle) > 1e-6;
  const halfW = imageWidth / 2;
  const halfH = imageHeight / 2;
  const scaleX = imageWidth / maskWidth;
  const scaleY = imageHeight / maskHeight;

  // Bucket foreground coordinates into maskHeight rows in image (or rotated image) space.
  const rowMin = new Float64Array(maskHeight);
  const rowMax = new Float64Array(maskHeight);
  const rowCount = new Int32Array(maskHeight);
  rowMin.fill(Infinity);
  rowMax.fill(-Infinity);

  let maxRowCount = 0;
  for (let my = 0; my < maskHeight; my++) {
    const sy = (my + 0.5) * scaleY;
    const base = my * maskWidth;
    for (let mx = 0; mx < maskWidth; mx++) {
      if (alphaBytes[base + mx] < activeThreshold) continue;
      let px = (mx + 0.5) * scaleX;
      let py = sy;
      if (hasRotation) {
        const dx = px - halfW;
        const dy = py - halfH;
        px = cos * dx - sin * dy + halfW;
        py = sin * dx + cos * dy + halfH;
      }
      const row = Math.max(0, Math.min(maskHeight - 1, Math.floor(py / scaleY)));
      if (px < rowMin[row]) rowMin[row] = px;
      if (px > rowMax[row]) rowMax[row] = px;
      const nextCount = ++rowCount[row];
      if (nextCount > maxRowCount) maxRowCount = nextCount;
    }
  }

  const minPixelsPerRow = Math.max(2, Math.floor(maxRowCount * 0.04));
  let topRow = -1;
  let bottomRow = -1;
  let subjectLeft = Infinity;
  let subjectRight = -Infinity;

  for (let r = 0; r < maskHeight; r++) {
    if (rowCount[r] < minPixelsPerRow) continue;
    if (topRow === -1) topRow = r;
    bottomRow = r;
    if (rowMin[r] < subjectLeft) subjectLeft = rowMin[r];
    if (rowMax[r] > subjectRight) subjectRight = rowMax[r];
  }
  if (topRow === -1 || bottomRow < topRow) return null;

  const subjectTopY = topRow * scaleY;
  const subjectBottomY = (bottomRow + 1) * scaleY;
  const subjectHeight = Math.max(1, subjectBottomY - subjectTopY);
  const subjectWidth = Math.max(1, subjectRight - subjectLeft);

  // Head band: top portion of the valid subject rows (captures single or side-by-side heads).
  const headBandHeight = Math.min(subjectHeight * 0.30, subjectWidth * 0.50);
  const headBottomY = Math.min(subjectBottomY, subjectTopY + Math.max(2 * scaleY, headBandHeight));
  const headEndRow = Math.min(bottomRow, Math.max(topRow, Math.ceil(headBottomY / scaleY) - 1));

  const leftSamples = [];
  const rightSamples = [];
  for (let r = topRow; r <= headEndRow; r++) {
    if (rowCount[r] < minPixelsPerRow) continue;
    leftSamples.push(rowMin[r]);
    rightSamples.push(rowMax[r]);
  }
  if (!leftSamples.length) {
    leftSamples.push(subjectLeft);
    rightSamples.push(subjectRight);
  }
  leftSamples.sort((a, b) => a - b);
  rightSamples.sort((a, b) => a - b);

  // Trimmed percentiles suppress stray hairs/noise while staying faithful to head width.
  const headLeft = percentileSorted(leftSamples, 0.15);
  const headRight = percentileSorted(rightSamples, 0.85);
  const headCenterX = (headLeft + headRight) / 2;
  const headWidth = Math.max(1, headRight - headLeft);

  return {
    headLeft,
    headRight,
    headCenterX,
    headTopY: subjectTopY,
    headWidth,
    subjectLeft,
    subjectRight,
    subjectTopY,
    subjectBottomY,
    subjectWidth,
    subjectHeight,
  };
}

function computeAutoFrameParams(options = {}) {
  const {
    alphaBytes,
    maskWidth,
    maskHeight,
    imageWidth,
    imageHeight,
    ratioWidth,
    ratioHeight,
    topMarginRatio = 0.08,
    rotationDeg = 0,
  } = options;

  const analysis = analyzeSubjectMask(alphaBytes, maskWidth, maskHeight, {
    imageWidth,
    imageHeight,
    rotationDeg,
  });
  if (!analysis) return null;

  const ratio = Math.max(0.01, (Number(ratioWidth) || imageWidth) / Math.max(1, Number(ratioHeight) || imageHeight));
  const baseCropW = Math.max(1, Math.round(Math.min(imageWidth, imageHeight * ratio)));
  const baseCropH = Math.max(1, Math.round(Math.min(imageHeight, imageWidth / ratio)));
  const marginTop = Math.max(0, Math.min(0.4, Number(topMarginRatio)));

  let scale = 1.0;
  // Keep comfortable horizontal breathing room around the head (at least ~14% each side).
  const minScale = Math.max(1 / 1.8, analysis.headWidth / (0.72 * baseCropW));

  // If headroom would push the crop past the bottom edge, zoom in gently.
  if (analysis.headTopY + (1 - marginTop) * baseCropH > imageHeight) {
    const denom = Math.max(1, (1 - marginTop) * baseCropH);
    const fitBottomScale = (imageHeight - analysis.headTopY) / denom;
    if (Number.isFinite(fitBottomScale) && fitBottomScale > 0) {
      scale = Math.max(minScale, Math.min(1.0, fitBottomScale));
    }
  }

  let cropW = baseCropW * scale;
  let cropH = baseCropH * scale;

  // Check side symmetry fit: zoom slightly if it avoids transparent side borders without crowding the head.
  if (analysis.headCenterX - cropW / 2 < 0 || analysis.headCenterX + cropW / 2 > imageWidth) {
    const minDistToEdge = Math.min(analysis.headCenterX, imageWidth - analysis.headCenterX);
    const fitSideScale = (2 * minDistToEdge) / baseCropW;
    const sideMinScale = Math.max(0.65, analysis.headWidth / (0.68 * baseCropW));
    if (fitSideScale >= sideMinScale && fitSideScale < scale) {
      scale = fitSideScale;
      cropW = baseCropW * scale;
      cropH = baseCropH * scale;
    }
  }

  cropW = Math.max(1, Math.round(cropW));
  cropH = Math.max(1, Math.round(cropH));

  const targetX = analysis.headCenterX - cropW / 2;
  const targetY = analysis.headTopY - marginTop * cropH;

  // Exact inverse of cropBox() in index.html.
  const frameSizeRaw = scale < 1 ? -100 * (1 / scale - 1) : 100 * (scale - 1);
  const denomX = Math.max(imageWidth - cropW, imageWidth * 0.24);
  const denomY = Math.max(imageHeight - cropH, imageHeight * 0.24);
  const frameXRaw = 50 + ((targetX - (imageWidth - cropW) / 2) / denomX) * 100;
  const frameYRaw = 50 + ((targetY - (imageHeight - cropH) / 2) / denomY) * 100;

  const roundHalf = v => Math.round(v * 2) / 2;
  const roundCent = v => Math.round(v * 100) / 100;

  const frameX = roundHalf(frameXRaw);
  const frameY = roundHalf(frameYRaw);
  const frameSize = roundCent(frameSizeRaw);

  // Actual integer box values resulting from those rounded slider settings.
  const actualX = Math.round((imageWidth - cropW) / 2 + (frameX - 50) / 100 * denomX);
  const actualY = Math.round((imageHeight - cropH) / 2 + (frameY - 50) / 100 * denomY);

  const leftMarginPx = Math.round(analysis.headLeft - actualX);
  const rightMarginPx = Math.round((actualX + cropW) - analysis.headRight);
  const topMarginPx = Math.round(analysis.headTopY - actualY);
  const topMarginPct = Number(((topMarginPx / Math.max(1, cropH)) * 100).toFixed(1));

  return {
    frameX,
    frameY,
    frameSize,
    headLeft: analysis.headLeft,
    headRight: analysis.headRight,
    headCenterX: analysis.headCenterX,
    headTopY: analysis.headTopY,
    leftMarginPx,
    rightMarginPx,
    topMarginPx,
    topMarginPct,
    cropWidth: cropW,
    cropHeight: cropH,
  };
}

globalThis.analyzeSubjectMask = analyzeSubjectMask;
globalThis.computeAutoFrameParams = computeAutoFrameParams;
