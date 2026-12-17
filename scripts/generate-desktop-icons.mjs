// Renders build-resources/dve-icon-source.png into transparent PNG icons for DVE-PDF.
// Run with Electron:
//   npx electron scripts/generate-desktop-icons.mjs
import { app, BrowserWindow, nativeImage } from 'electron';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const png = readFileSync(resolve(root, 'build-resources/dve-icon-source.png'));
const SIZE = 1024;

const outputs = [
  { path: 'build-resources/icon.png', size: 1024 },
  { path: 'public/images/dve-pdf-logo.png', size: 512 },
  { path: 'public/images/dve-pdf-icon-512.png', size: 512 },
  { path: 'public/images/cit-pdf-icon-512.png', size: 512 },
  { path: 'public/images/favicon-512x512.png', size: 512 },
  { path: 'public/images/favicon-192x192.png', size: 192 },
  { path: 'public/images/apple-touch-icon.png', size: 180 },
];

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 200, height: 200, show: false });
  await win.loadURL('about:blank');

  const result = await win.webContents.executeJavaScript(`
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        const srcCanvas = document.createElement('canvas');
        srcCanvas.width = w;
        srcCanvas.height = h;
        const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        const imgData = ctx.getImageData(0, 0, w, h);
        const data = imgData.data;

        // BFS flood-fill from outer borders through connected near-white pixels
        const visited = new Uint8Array(w * h);
        const queue = new Int32Array(w * h);
        let head = 0;
        let tail = 0;

        const isNearWhite = (idx) => {
          const p = idx * 4;
          const r = data[p], g = data[p + 1], b = data[p + 2];
          const minC = Math.min(r, g, b);
          const maxC = Math.max(r, g, b);
          return minC >= 225 && (maxC - minC) <= 25;
        };

        const pushIfBg = (x, y) => {
          if (x < 0 || x >= w || y < 0 || y >= h) return;
          const idx = y * w + x;
          if (visited[idx] || !isNearWhite(idx)) return;
          visited[idx] = 1;
          queue[tail++] = idx;
        };

        for (let x = 0; x < w; x++) {
          pushIfBg(x, 0);
          pushIfBg(x, h - 1);
        }
        for (let y = 0; y < h; y++) {
          pushIfBg(0, y);
          pushIfBg(w - 1, y);
        }

        while (head < tail) {
          const idx = queue[head++];
          const p = idx * 4;
          const minC = Math.min(data[p], data[p + 1], data[p + 2]);
          if (minC >= 246) {
            data[p + 3] = 0;
          } else {
            const alpha = Math.round(((246 - minC) / 21) * 255);
            const t = alpha / 255;
            if (t > 0.02) {
              data[p] = Math.max(0, Math.min(255, Math.round((data[p] - 255 * (1 - t)) / t)));
              data[p + 1] = Math.max(0, Math.min(255, Math.round((data[p + 1] - 255 * (1 - t)) / t)));
              data[p + 2] = Math.max(0, Math.min(255, Math.round((data[p + 2] - 255 * (1 - t)) / t)));
            }
            data[p + 3] = alpha;
          }
          const x = idx % w;
          const y = (idx - x) / w;
          pushIfBg(x - 1, y);
          pushIfBg(x + 1, y);
          pushIfBg(x, y - 1);
          pushIfBg(x, y + 1);
        }

        ctx.putImageData(imgData, 0, 0);

        // Find tight bounding box of non-transparent pixels
        let minX = w, minY = h, maxX = -1, maxY = -1;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            if (data[(y * w + x) * 4 + 3] > 8) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }

        const cw = maxX - minX + 1;
        const ch = maxY - minY + 1;
        const side = Math.max(cw, ch);
        const pad = Math.round(${SIZE} * 0.06);
        const inner = ${SIZE} - pad * 2;
        const scale = inner / side;
        const drawW = cw * scale;
        const drawH = ch * scale;
        const dx = (${SIZE} - drawW) / 2;
        const dy = (${SIZE} - drawH) / 2;

        const outCanvas = document.createElement('canvas');
        outCanvas.width = outCanvas.height = ${SIZE};
        const outCtx = outCanvas.getContext('2d');
        outCtx.imageSmoothingEnabled = true;
        outCtx.imageSmoothingQuality = 'high';
        outCtx.drawImage(srcCanvas, minX, minY, cw, ch, dx, dy, drawW, drawH);

        const outImg = outCtx.getImageData(0, 0, ${SIZE}, ${SIZE}).data;
        const cornerAlpha = outImg[(10 * ${SIZE} + 10) * 4 + 3];
        const centerAlpha = outImg[(512 * ${SIZE} + 512) * 4 + 3];
        resolve({ dataUrl: outCanvas.toDataURL('image/png'), cornerAlpha, centerAlpha, cw, ch });
      };
      img.onerror = () => reject(new Error('Could not load dve-icon-source.png'));
      img.src = 'data:image/png;base64,${png.toString('base64')}';
    })
  `);

  console.log(
    `Processed source crop=${result.cw}x${result.ch}, cornerAlpha=${result.cornerAlpha}, centerAlpha=${result.centerAlpha}`
  );
  if (result.cornerAlpha !== 0 || result.centerAlpha !== 255) {
    throw new Error(
      `Unexpected alpha check: corner=${result.cornerAlpha}, center=${result.centerAlpha}`
    );
  }

  const image = nativeImage.createFromDataURL(result.dataUrl);
  for (const { path, size } of outputs) {
    const target = resolve(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(
      target,
      image.resize({ width: size, height: size, quality: 'best' }).toPNG()
    );
    console.log(`wrote ${path} (${size}x${size})`);
  }
  app.quit();
});
