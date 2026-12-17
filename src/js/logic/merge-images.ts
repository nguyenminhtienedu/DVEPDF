import { PDFDocument } from 'pdf-lib';

const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'bmp',
  'gif',
  'svg',
  'avif',
]);

function getExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/**
 * Returns true when `file` is a supported raster/vector image that can be
 * converted to a single-page PDF for merging.
 */
export function isMergeImageFile(file: Pick<File, 'type' | 'name'>): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  return IMAGE_EXTENSIONS.has(getExtension(file.name));
}

/**
 * Returns true when `file` is either a PDF or a supported image.
 */
export function isMergeSupportedFile(
  file: Pick<File, 'type' | 'name'>
): boolean {
  const isPdf =
    file.type === 'application/pdf' || getExtension(file.name) === 'pdf';
  return isPdf || isMergeImageFile(file);
}

function fitPageDimensions(width: number, height: number): {
  pageWidth: number;
  pageHeight: number;
} {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  // Normalize to A4 long/short side (~595.28 x 841.89 pt) while preserving exact aspect ratio
  if (safeW >= safeH) {
    const pageWidth = 841.89;
    const pageHeight = Math.max(36, pageWidth * (safeH / safeW));
    return { pageWidth, pageHeight };
  }
  const pageWidth = 595.28;
  const pageHeight = Math.max(36, pageWidth * (safeH / safeW));
  return { pageWidth, pageHeight };
}

/**
 * Wraps PNG or JPEG bytes into a single-page PDF `File` with matching aspect ratio.
 */
export async function imageBytesToSinglePagePdf(
  bytes: Uint8Array,
  mime: 'image/png' | 'image/jpeg',
  originalName: string
): Promise<File> {
  const doc = await PDFDocument.create();
  const embedded =
    mime === 'image/jpeg' ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
  const { pageWidth, pageHeight } = fitPageDimensions(
    embedded.width,
    embedded.height
  );
  const page = doc.addPage([pageWidth, pageHeight]);
  page.drawImage(embedded, {
    x: 0,
    y: 0,
    width: pageWidth,
    height: pageHeight,
  });
  const pdfBytes = await doc.save();
  const safeName = originalName.toLowerCase().endsWith('.pdf')
    ? originalName
    : `${originalName}.pdf`;
  return new File([new Uint8Array(pdfBytes)], safeName, {
    type: 'application/pdf',
    lastModified: Date.now(),
  });
}

async function rasterizeImageFileToPng(file: File): Promise<Uint8Array> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () =>
        reject(new Error(`Không đọc được ảnh: ${file.name}`));
      el.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, img.naturalWidth || img.width || 1);
    canvas.height = Math.max(1, img.naturalHeight || img.height || 1);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/png')
    );
    if (!blob) throw new Error(`Không chuyển đổi được ảnh: ${file.name}`);
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Converts a picked/dropped image `File` into a single-page PDF `File`.
 */
export async function convertImageFileToPdf(file: File): Promise<File> {
  const ext = getExtension(file.name);
  const mime = (file.type || '').toLowerCase();

  if (mime === 'image/png' || ext === 'png') {
    const raw = new Uint8Array(await file.arrayBuffer());
    return imageBytesToSinglePagePdf(raw, 'image/png', file.name);
  }

  if (mime === 'image/jpeg' || mime === 'image/jpg' || ext === 'jpg' || ext === 'jpeg') {
    const raw = new Uint8Array(await file.arrayBuffer());
    return imageBytesToSinglePagePdf(raw, 'image/jpeg', file.name);
  }

  const pngBytes = await rasterizeImageFileToPng(file);
  return imageBytesToSinglePagePdf(pngBytes, 'image/png', file.name);
}

/**
 * Normalizes a mixed batch of PDF and image files into PDF `File` objects,
 * skipping unsupported file types while preserving order.
 */
export async function normalizeMergeFiles(files: File[]): Promise<File[]> {
  const out: File[] = [];
  for (const file of files) {
    if (!isMergeSupportedFile(file)) continue;
    if (isMergeImageFile(file)) {
      out.push(await convertImageFileToPdf(file));
    } else {
      out.push(file);
    }
  }
  return out;
}
