// Mathematical, non-generative HD sharpness module:
// - Automatic optical blur sigma estimation (re-blur gradient ratio)
// - Tiled adaptive Richardson-Lucy Total-Variation deconvolution (luminance-only, Sobel edge mask)
// - Tiled SPAN x2 PSNR (non-GAN Apache-2.0 pretrain, fused convolutions) for 2x HD upscaling

export const ORT_SHARP_RUNTIME = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

export const SPAN_X2_MODEL = {
  url: 'https://huggingface.co/loginex/lanterna-studio-models/resolve/c7966387daf542339f84da3873b6db73a2ec1c31/span-x2.onnx',
  sha256: '686059ead488e40dc9044d768de8f61d76927227427bd4d83408751bf6a23266',
  inputName: 'image',
  outputName: 'upscaled',
  scale: 2,
};

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function gaussianKernel(sigma) {
  const rad = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(2 * rad + 1);
  const invTwoSigmaSq = 0.5 / (sigma * sigma);
  let sum = 0;
  for (let i = -rad; i <= rad; i++) {
    const v = Math.exp(-i * i * invTwoSigmaSq);
    kernel[i + rad] = v;
    sum += v;
  }
  const invSum = 1 / sum;
  for (let i = 0; i < kernel.length; i++) kernel[i] *= invSum;
  return kernel;
}

export function convolveSeparable(src, dst, tmp, width, height, rad, kernel) {
  const maxX = width - 1;
  const maxY = height - 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let dx = -rad; dx <= rad; dx++) {
        const xx = x + dx;
        const cx = xx < 0 ? 0 : xx > maxX ? maxX : xx;
        sum += src[row + cx] * kernel[dx + rad];
      }
      tmp[row + x] = sum;
    }
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let dy = -rad; dy <= rad; dy++) {
        const yy = y + dy;
        const cy = yy < 0 ? 0 : yy > maxY ? maxY : yy;
        sum += tmp[cy * width + x] * kernel[dy + rad];
      }
      dst[row + x] = sum;
    }
  }
}

export function estimateBlurSigma(rgba, width, height) {
  if (width < 6 || height < 6) return 1.05;
  const n = width * height;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    lum[i] = (0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]) / 255;
  }
  const refKernel = gaussianKernel(1.0);
  const refRad = (refKernel.length - 1) >> 1;
  const blurred = new Float32Array(n);
  const tmp = new Float32Array(n);
  convolveSeparable(lum, blurred, tmp, width, height, refRad, refKernel);

  const ratios = [];
  for (let y = 2; y < height - 2; y++) {
    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      const i = row + x;
      if (rgba[i * 4 + 3] < 200) continue;
      const gx0 = lum[i + 1] - lum[i - 1];
      const gy0 = lum[i + width] - lum[i - width];
      const g0 = Math.sqrt(gx0 * gx0 + gy0 * gy0);
      if (g0 < 0.08) continue;
      const gx1 = blurred[i + 1] - blurred[i - 1];
      const gy1 = blurred[i + width] - blurred[i - width];
      const g1 = Math.sqrt(gx1 * gx1 + gy1 * gy1);
      if (g1 > 1e-4 && g0 > g1 * 1.02) {
        ratios.push(g0 / g1);
      }
    }
  }
  if (ratios.length < 20) return 1.05;
  ratios.sort((a, b) => a - b);
  const r = ratios[Math.floor(ratios.length * 0.65)];
  const rawSigma = 1 / Math.sqrt(Math.max(0.15, r * r - 1));
  return clamp(rawSigma, 0.80, 1.45);
}

export function rlIterationsForSigma(sigma) {
  return Math.round(12 + ((clamp(sigma, 0.80, 1.45) - 0.80) / 0.65) * 6);
}

export function deconvolveRLTVTile(
  rgba,
  width,
  height,
  { sigma = 1.15, iterations, tvWeight = 0.0020, contrastThresh = 0.016 } = {},
) {
  const n = width * height;
  const iters = iterations ?? rlIterationsForSigma(sigma);
  const eps = 1e-4;
  const tvEpsSq = 0.012 * 0.012;
  const y0 = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    y0[i] = (0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]) / 255 + eps;
  }

  // Sobel edge-confidence mask protects flat skin/bokeh noise while fully sharpening real edges.
  const mask = new Float32Array(n);
  const ramp = contrastThresh * 2.2;
  for (let y = 0; y < height; y++) {
    const ym = (y > 0 ? y - 1 : 0) * width;
    const yc = y * width;
    const yp = (y < height - 1 ? y + 1 : height - 1) * width;
    for (let x = 0; x < width; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < width - 1 ? x + 1 : width - 1;
      const gx = (y0[ym + xp] + 2 * y0[yc + xp] + y0[yp + xp]) - (y0[ym + xm] + 2 * y0[yc + xm] + y0[yp + xm]);
      const gy = (y0[yp + xm] + 2 * y0[yp + x] + y0[yp + xp]) - (y0[ym + xm] + 2 * y0[ym + x] + y0[ym + xp]);
      const grad = Math.sqrt(gx * gx + gy * gy) * 0.25;
      const t = clamp((grad - contrastThresh) / ramp, 0, 1);
      mask[yc + x] = t * t * (3 - 2 * t);
    }
  }

  const tmp = new Float32Array(n);
  const maskSmooth = new Float32Array(n);
  const maskKernel = gaussianKernel(1.3);
  convolveSeparable(mask, maskSmooth, tmp, width, height, (maskKernel.length - 1) >> 1, maskKernel);

  const psfKernel = gaussianKernel(sigma);
  const psfRad = (psfKernel.length - 1) >> 1;
  let uBuf = new Float32Array(y0);
  let nextU = new Float32Array(n);
  const conv = new Float32Array(n);
  const ratio = new Float32Array(n);
  const corr = new Float32Array(n);

  for (let it = 0; it < iters; it++) {
    convolveSeparable(uBuf, conv, tmp, width, height, psfRad, psfKernel);
    for (let i = 0; i < n; i++) {
      const c = conv[i];
      ratio[i] = y0[i] / (c > eps ? c : eps);
    }
    convolveSeparable(ratio, corr, tmp, width, height, psfRad, psfKernel);
    for (let y = 0; y < height; y++) {
      const row = y * width;
      const ym = (y > 0 ? y - 1 : 0) * width;
      const yp = (y < height - 1 ? y + 1 : height - 1) * width;
      for (let x = 0; x < width; x++) {
        const i = row + x;
        const xm = x > 0 ? x - 1 : 0;
        const xp = x < width - 1 ? x + 1 : width - 1;
        const u = uBuf[i];
        const ux = uBuf[row + xp] - u;
        const uy = uBuf[yp + x] - u;
        const uxm = u - uBuf[row + xm];
        const uym = u - uBuf[ym + x];
        const uyAtXm = uBuf[yp + xm] - uBuf[row + xm];
        const uxAtYm = uBuf[ym + xp] - uBuf[ym + x];
        const gxy = Math.sqrt(ux * ux + uy * uy + tvEpsSq);
        const div =
          (ux / gxy - uxm / Math.sqrt(uxm * uxm + uyAtXm * uyAtXm + tvEpsSq)) +
          (uy / gxy - uym / Math.sqrt(uxAtYm * uxAtYm + uym * uym + tvEpsSq));
        const reg = clamp(1 - tvWeight * div, 0.82, 1.18);
        const v = (u * corr[i]) / reg;
        nextU[i] = v < eps ? eps : v > 1 + eps ? 1 + eps : v;
      }
    }
    const swap = uBuf;
    uBuf = nextU;
    nextU = swap;
  }

  const out = new Uint8ClampedArray(rgba);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (out[p + 3] === 0) continue;
    const m = 0.12 + 0.88 * maskSmooth[i];
    const delta = (uBuf[i] - y0[i]) * m * 255;
    const r = out[p];
    const g = out[p + 1];
    const b = out[p + 2];
    const lo = -Math.min(r, g, b);
    const hi = 255 - Math.max(r, g, b);
    const bounded = delta < lo ? lo : delta > hi ? hi : delta;
    out[p] = clamp(Math.round(r + bounded), 0, 255);
    out[p + 1] = clamp(Math.round(g + bounded), 0, 255);
    out[p + 2] = clamp(Math.round(b + bounded), 0, 255);
  }
  return { data: out, sigma, iterations: iters };
}

export function rgbaToPlanarRgb01(
  rgba,
  width,
  height,
  insetX = 0,
  insetY = 0,
  subW = width,
  subH = height,
) {
  const plane = subW * subH;
  const tensor = new Float32Array(3 * plane);
  const inv = 1 / 255;
  for (let y = 0; y < subH; y++) {
    const srcRow = (insetY + y) * width + insetX;
    const dstRow = y * subW;
    for (let x = 0; x < subW; x++) {
      const p = (srcRow + x) * 4;
      const d = dstRow + x;
      tensor[d] = rgba[p] * inv;
      tensor[plane + d] = rgba[p + 1] * inv;
      tensor[2 * plane + d] = rgba[p + 2] * inv;
    }
  }
  return tensor;
}

export function writeSpanTileToImageData(
  tensorData,
  tensorW,
  tensorH,
  cropX2,
  cropY2,
  tileImageData,
) {
  const plane = tensorW * tensorH;
  if (!tensorData || tensorData.length !== 3 * plane) {
    throw Error('SPAN ×2 devolvió dimensiones inesperadas.');
  }
  const { width: outW, height: outH, data } = tileImageData;
  for (let y = 0; y < outH; y++) {
    const sy = cropY2 + y;
    const srcRow = sy * tensorW;
    const dstRow = y * outW;
    for (let x = 0; x < outW; x++) {
      const si = srcRow + cropX2 + x;
      const r = tensorData[si];
      const g = tensorData[plane + si];
      const b = tensorData[2 * plane + si];
      if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
        throw Error('SPAN ×2 devolvió valores no válidos.');
      }
      const di = (dstRow + x) * 4;
      if (data[di + 3] === 0) continue;
      data[di] = clamp(Math.round(r * 255), 0, 255);
      data[di + 1] = clamp(Math.round(g * 255), 0, 255);
      data[di + 2] = clamp(Math.round(b * 255), 0, 255);
    }
  }
}

export function estimateImageBlurSigma(image, createCanvas = (w, h) => new OffscreenCanvas(w, h)) {
  const { width, height } = image;
  const scale = Math.min(1, 512 / Math.max(width, height));
  const sw = Math.max(1, Math.round(width * scale));
  const sh = Math.max(1, Math.round(height * scale));
  const canvas = createCanvas(sw, sh);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, sw, sh);
  const pixels = ctx.getImageData(0, 0, sw, sh);
  return estimateBlurSigma(pixels.data, sw, sh);
}

export async function runOpticalDeconvPipeline({
  image,
  report = () => {},
  waitForResume = async () => {},
  started = performance.now(),
  createCanvas = (w, h) => new OffscreenCanvas(w, h),
}) {
  const { width, height } = image;
  report('Midiendo desenfoque óptico…');
  const sigma = estimateImageBlurSigma(image, createCanvas);
  const iterations = rlIterationsForSigma(sigma);
  const core = 256;
  const halo = 20;

  const outCanvas = createCanvas(width, height);
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  const tileCanvas = createCanvas(Math.min(width, core + 2 * halo), Math.min(height, core + 2 * halo));
  const tileCtx = tileCanvas.getContext('2d', { willReadFrequently: true });

  const totalPixels = width * height;
  let completed = 0;
  for (let y = 0; y < height; y += core) {
    const ch = Math.min(core, height - y);
    const top = Math.max(0, y - halo);
    const bottom = Math.min(height, y + ch + halo);
    const th = bottom - top;
    for (let x = 0; x < width; x += core) {
      await waitForResume();
      const cw = Math.min(core, width - x);
      const left = Math.max(0, x - halo);
      const right = Math.min(width, x + cw + halo);
      const tw = right - left;

      tileCanvas.width = tw;
      tileCanvas.height = th;
      tileCtx.drawImage(image, left, top, tw, th, 0, 0, tw, th);
      const srcImg = tileCtx.getImageData(0, 0, tw, th);
      const { data } = deconvolveRLTVTile(srcImg.data, tw, th, { sigma, iterations });

      const outImg = outCtx.createImageData(cw, ch);
      const insetX = x - left;
      const insetY = y - top;
      for (let row = 0; row < ch; row++) {
        const sStart = ((insetY + row) * tw + insetX) * 4;
        outImg.data.set(data.subarray(sStart, sStart + cw * 4), row * cw * 4);
      }
      outCtx.putImageData(outImg, x, y);

      completed += cw * ch;
      const pct = Math.round((100 * completed) / totalPixels);
      report('Aplicando deconvolución óptica RL-TV (σ=' + sigma.toFixed(2) + ') · ' + pct + ' %');
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }

  const png = await outCanvas.convertToBlob({ type: 'image/png' });
  return {
    png,
    nativeFocus: true,
    sharpMode: 'deconv',
    sigma,
    iterations,
    route: 'Deconvolución óptica RL-TV (1×)',
    width,
    height,
    duration: Math.round(performance.now() - started),
  };
}

async function readTensorCpuData(tensor) {
  return tensor.location === 'cpu' || tensor.location === undefined ? tensor.data : await tensor.getData();
}

export async function runSharpHdPipeline({
  image,
  adapter,
  useCpu,
  loadVerifiedModel,
  createBands,
  restorationSource,
  waitForResume = async () => {},
  report = () => {},
  progress = () => {},
  started = performance.now(),
  large = false,
  ortModule,
  runtimeBase = ORT_SHARP_RUNTIME,
  createCanvas = (w, h) => new OffscreenCanvas(w, h),
}) {
  const wantWebGpu = !useCpu && !!adapter;
  const route = 'RL-TV + SPAN ×2 PSNR · ' + (wantWebGpu ? 'WebGPU' : 'CPU/WASM');
  const { width, height } = image;

  report('Midiendo desenfoque óptico…');
  const sigma = estimateImageBlurSigma(image, createCanvas);
  const iterations = rlIterationsForSigma(sigma);

  report('Preparando ' + route + '…');
  const rawModel = await loadVerifiedModel(
    SPAN_X2_MODEL.url,
    SPAN_X2_MODEL.sha256,
    msg => report('SPAN ×2 PSNR · ' + msg),
  );
  const modelBytes = rawModel instanceof Uint8Array ? rawModel : new Uint8Array(rawModel);

  const ort = ortModule || (await import(runtimeBase + (wantWebGpu ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs')));
  const configuredThreads =
    typeof self !== 'undefined' && self.crossOriginIsolated
      ? Math.min(4, (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 1)
      : 1;
  if (ort.env?.wasm) {
    ort.env.wasm.wasmPaths = runtimeBase;
    ort.env.wasm.proxy = false;
    ort.env.wasm.simd = true;
    ort.env.wasm.numThreads = configuredThreads;
  }

  async function createWasmSession(bytes) {
    try {
      return await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
    } catch (error) {
      if (ort.env?.wasm && ort.env.wasm.numThreads > 1) {
        ort.env.wasm.numThreads = 1;
        return await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
      }
      throw error;
    }
  }

  let session;
  let bands;
  try {
    if (wantWebGpu) {
      let refSession;
      let gpuProbeIn;
      let cpuProbeIn;
      let gpuProbeOut;
      let cpuProbeOut;
      try {
        if (ort.env?.webgpu) ort.env.webgpu.adapter = adapter;
        session = await ort.InferenceSession.create(modelBytes, {
          executionProviders: ['webgpu'],
          extra: { session: { disable_cpu_ep_fallback: '1' } },
        });
        // Verify WebGPU numerical fidelity on a tiny 16x16 probe against WASM reference.
        const probeSide = 16;
        const probeLen = 3 * probeSide * probeSide;
        const probeData = new Float32Array(probeLen);
        for (let i = 0; i < probeLen; i++) probeData[i] = (i % 251) / 250;
        const inName = session.inputNames?.[0] || SPAN_X2_MODEL.inputName;
        const outName = session.outputNames?.[0] || SPAN_X2_MODEL.outputName;

        gpuProbeIn = new ort.Tensor('float32', probeData, [1, 3, probeSide, probeSide]);
        gpuProbeOut = await session.run({ [inName]: gpuProbeIn });
        const gpuTensor = gpuProbeOut[outName] || Object.values(gpuProbeOut)[0];
        const gpuVals = await readTensorCpuData(gpuTensor);
        if (gpuTensor.dims?.join(',') !== [1, 3, probeSide * 2, probeSide * 2].join(',')) {
          throw Error('WebGPU devolvió dimensiones inesperadas en SPAN ×2.');
        }

        refSession = await createWasmSession(modelBytes);
        const refInName = refSession.inputNames?.[0] || SPAN_X2_MODEL.inputName;
        const refOutName = refSession.outputNames?.[0] || SPAN_X2_MODEL.outputName;
        cpuProbeIn = new ort.Tensor('float32', probeData, [1, 3, probeSide, probeSide]);
        cpuProbeOut = await refSession.run({ [refInName]: cpuProbeIn });
        const cpuTensor = cpuProbeOut[refOutName] || Object.values(cpuProbeOut)[0];
        const cpuVals = await readTensorCpuData(cpuTensor);

        let diffSum = 0;
        for (let i = 0; i < gpuVals.length; i++) {
          const g = gpuVals[i];
          const c = cpuVals[i];
          if (!Number.isFinite(g) || !Number.isFinite(c)) {
            throw Error('SPAN ×2 devolvió valores no válidos en la prueba WebGPU.');
          }
          diffSum += Math.abs(g - c);
        }
        if (diffSum / gpuVals.length > 4 / 255) {
          throw Error('La salida de WebGPU divergió de la referencia CPU.');
        }
      } catch {
        return { cpuFallback: true };
      } finally {
        gpuProbeIn?.dispose?.();
        cpuProbeIn?.dispose?.();
        for (const t of Object.values(gpuProbeOut || {})) t?.dispose?.();
        for (const t of Object.values(cpuProbeOut || {})) t?.dispose?.();
        await refSession?.release?.();
      }
    } else {
      session = await createWasmSession(modelBytes);
    }

    const spanHalo = 12;
    const rlHalo = 18;
    const totalHalo = spanHalo + rlHalo;
    const limit = adapter
      ? Math.min(adapter.limits?.maxStorageBufferBindingSize ?? Infinity, adapter.limits?.maxBufferSize ?? Infinity)
      : Infinity;
    const candidates = wantWebGpu ? [192, 128, 96, 64] : [128];
    const core = candidates.find(side => (side + 2 * spanHalo) ** 2 * 48 * 4 <= limit) || 64;

    if (large && createBands) {
      bands = createBands(width * 2, height * 2, image);
    }
    const source = bands && restorationSource ? restorationSource(image) : createCanvas(width, height).getContext('2d', { willReadFrequently: true });
    const result = bands || createCanvas(width * 2, height * 2).getContext('2d', { willReadFrequently: true });
    if (!bands) {
      source.drawImage(image, 0, 0);
      result.imageSmoothingQuality = 'high';
      result.drawImage(image, 0, 0, width * 2, height * 2);
    }

    const inputName = session.inputNames?.[0] || SPAN_X2_MODEL.inputName;
    const outputName = session.outputNames?.[0] || SPAN_X2_MODEL.outputName;
    const totalPixels = width * height;
    let completed = 0;

    for (let y = 0; y < height; y += core) {
      const ch = Math.min(core, height - y);
      if (bands) {
        bands.begin(y * 2, ch * 2);
        bands.drawBase(image);
      }
      for (let x = 0; x < width; x += core) {
        await waitForResume();
        const cw = Math.min(core, width - x);
        const rlLeft = Math.max(0, x - totalHalo);
        const rlTop = Math.max(0, y - totalHalo);
        const rlRight = Math.min(width, x + cw + totalHalo);
        const rlBottom = Math.min(height, y + ch + totalHalo);
        const rlW = rlRight - rlLeft;
        const rlH = rlBottom - rlTop;

        const spLeft = Math.max(0, x - spanHalo);
        const spTop = Math.max(0, y - spanHalo);
        const spRight = Math.min(width, x + cw + spanHalo);
        const spBottom = Math.min(height, y + ch + spanHalo);
        const spW = spRight - spLeft;
        const spH = spBottom - spTop;

        const rlRgba = source.getImageData(rlLeft, rlTop, rlW, rlH).data;
        const { data: sharpRgba } = deconvolveRLTVTile(rlRgba, rlW, rlH, { sigma, iterations });
        const inputData = rgbaToPlanarRgb01(sharpRgba, rlW, rlH, spLeft - rlLeft, spTop - rlTop, spW, spH);

        let inputTensor;
        let outputs;
        let outData;
        try {
          inputTensor = new ort.Tensor('float32', inputData, [1, 3, spH, spW]);
          outputs = await session.run({ [inputName]: inputTensor });
          const outTensor = outputs[outputName] || Object.values(outputs)[0];
          outData = await readTensorCpuData(outTensor);
          const tile = result.getImageData(x * 2, y * 2, cw * 2, ch * 2);
          writeSpanTileToImageData(outData, spW * 2, spH * 2, (x - spLeft) * 2, (y - spTop) * 2, tile);
          result.putImageData(tile, x * 2, y * 2);
        } catch (error) {
          if (wantWebGpu) return { cpuFallback: true };
          throw error;
        } finally {
          inputTensor?.dispose?.();
          for (const t of Object.values(outputs || {})) t?.dispose?.();
        }

        completed += cw * ch;
        progress({
          progress: Math.round((100 * completed) / totalPixels),
          backend: wantWebGpu ? 'webgpu' : 'wasm',
          route,
          core,
        });
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      if (bands) await bands.flush();
    }

    const output = bands ? await bands.finish() : { png: await result.canvas.convertToBlob({ type: 'image/png' }) };
    return {
      ...output,
      super2: true,
      sharpMode: 'sharp_hd',
      sigma,
      iterations,
      route,
      width,
      height,
      processingMs: Math.round(performance.now() - started),
    };
  } finally {
    await bands?.abort?.();
    await session?.release?.();
  }
}
