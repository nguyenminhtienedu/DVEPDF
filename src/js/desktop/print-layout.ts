import { degrees, PDFDocument, PDFName, rgb } from 'pdf-lib';
import type { PrintPaperSize } from './bridge.js';
import { parsePageRanges } from './print-ranges.js';

export type PrintRangeMode = 'all' | 'current' | 'custom';
export type PrintSubset = 'all' | 'odd' | 'even';
export type PrintOrientation = 'auto' | 'portrait' | 'landscape';
export type PrintHandlingMode = 'scale' | 'multiple' | 'booklet';
export type PrintScaleMode = 'none' | 'fit' | 'shrink' | 'custom';
export type PrintPageOrder = 'horizontal' | 'vertical';
export type PrintBookletSubset = 'both' | 'front' | 'back';
export type PrintWhatMode = 'documentAndAnnots' | 'documentOnly' | 'flatten';

export const PAPER_POINTS: Record<PrintPaperSize, [number, number]> = {
  A3: [841.89, 1190.55],
  A4: [595.28, 841.89],
  A5: [419.53, 595.28],
  Letter: [612, 792],
  Legal: [612, 1008],
};

// Typical unprintable printer margin (~0.25 inch = 18 pt) for "Fit/Shrink to printer margins" preview & PDF layout
export const PRINTER_MARGIN_PT = 18;

export interface SelectPagesOptions {
  total: number;
  mode: PrintRangeMode;
  currentPage: number;
  customRange: string;
  subset: PrintSubset;
  reverse: boolean;
}

/**
 * Resolves the 1-based page list after applying Range, Subset (odd/even), and Reverse.
 * Returns `null` when custom range syntax is invalid.
 */
export function selectPrintPages(options: SelectPagesOptions): number[] | null {
  const { total, mode, currentPage, customRange, subset, reverse } = options;
  if (total < 1) return [];

  let base: number[];
  if (mode === 'current') {
    const safeCurrent = Math.min(total, Math.max(1, Math.floor(currentPage) || 1));
    base = [safeCurrent];
  } else if (mode === 'custom') {
    const parsed = parsePageRanges(customRange, total);
    if (!parsed) return null;
    base = parsed;
  } else {
    base = Array.from({ length: total }, (_, i) => i + 1);
  }

  let filtered = base;
  if (subset === 'odd') {
    filtered = base.filter((p) => p % 2 === 1);
  } else if (subset === 'even') {
    filtered = base.filter((p) => p % 2 === 0);
  }

  if (reverse) {
    filtered = [...filtered].reverse();
  }
  return filtered;
}

export interface NupGridSpec {
  cols: number;
  rows: number;
  /** Number of sheets produced. */
  sheets: number;
  /** Sheets[sheetIndex] holds ordered cell entries (1-based page numbers or null). */
  assignments: Array<Array<number | null>>;
}

/**
 * Computes rows/columns and cell-to-page assignments for Multiple Pages Per Sheet (N-up).
 */
export function computeNupGrid(
  pages: number[],
  pagesPerSheet: number,
  order: PrintPageOrder,
  sheetLandscape: boolean
): NupGridSpec {
  const n = [2, 4, 6, 9, 16].includes(pagesPerSheet) ? pagesPerSheet : 4;
  let cols = 2;
  let rows = 2;
  if (n === 2) {
    cols = sheetLandscape ? 2 : 1;
    rows = sheetLandscape ? 1 : 2;
  } else if (n === 4) {
    cols = 2;
    rows = 2;
  } else if (n === 6) {
    cols = sheetLandscape ? 3 : 2;
    rows = sheetLandscape ? 2 : 3;
  } else if (n === 9) {
    cols = 3;
    rows = 3;
  } else if (n === 16) {
    cols = 4;
    rows = 4;
  }

  const perSheet = cols * rows;
  const totalSheets = Math.max(1, Math.ceil(pages.length / perSheet));
  const assignments: Array<Array<number | null>> = [];

  for (let s = 0; s < totalSheets; s++) {
    const slice = pages.slice(s * perSheet, (s + 1) * perSheet);
    const grid = new Array<number | null>(perSheet).fill(null);
    for (let idx = 0; idx < slice.length; idx++) {
      if (order === 'horizontal') {
        grid[idx] = slice[idx];
      } else {
        // Fill column by column (top-to-bottom, left-to-right)
        const col = Math.floor(idx / rows);
        const row = idx % rows;
        const targetIndex = row * cols + col;
        grid[targetIndex] = slice[idx];
      }
    }
    assignments.push(grid);
  }

  return { cols, rows, sheets: totalSheets, assignments };
}

export interface BookletSpread {
  sheetIndex: number;
  side: 'front' | 'back';
  leftPage: number | null;
  rightPage: number | null;
}

/**
 * Generates saddle-stitch booklet 2-up spreads in duplex printing order.
 * Pads page list with `null` blanks up to the nearest multiple of 4.
 */
export function computeBookletSpreads(
  pages: number[],
  subset: PrintBookletSubset = 'both'
): BookletSpread[] {
  if (pages.length === 0) return [];
  const paddedLen = Math.ceil(pages.length / 4) * 4;
  const padded: Array<number | null> = Array.from(
    { length: paddedLen },
    (_, i) => (i < pages.length ? pages[i] : null)
  );

  const spreads: BookletSpread[] = [];
  const numPhysicalSheets = paddedLen / 4;
  for (let i = 0; i < numPhysicalSheets; i++) {
    const frontLeft = padded[paddedLen - 1 - 2 * i];
    const frontRight = padded[2 * i];
    const backLeft = padded[2 * i + 1];
    const backRight = padded[paddedLen - 2 - 2 * i];

    if (subset === 'both' || subset === 'front') {
      spreads.push({
        sheetIndex: i,
        side: 'front',
        leftPage: frontLeft,
        rightPage: frontRight,
      });
    }
    if (subset === 'both' || subset === 'back') {
      spreads.push({
        sheetIndex: i,
        side: 'back',
        leftPage: backLeft,
        rightPage: backRight,
      });
    }
  }
  return spreads;
}

export interface ScalePlacement {
  scale: number;
  quarterTurn: boolean;
  drawnWidth: number;
  drawnHeight: number;
  /** Offset from left of sheet in points (always >= 0). */
  offsetX: number;
  /** Offset from top of sheet in points (preview coordinate system). */
  offsetTopY: number;
  /** Offset from bottom of sheet in points (PDF coordinate system). */
  offsetBottomY: number;
}

export interface ComputeScalePlacementInput {
  docWidth: number;
  docHeight: number;
  sheetWidth: number;
  sheetHeight: number;
  scaleMode: PrintScaleMode;
  customScalePct: number;
  autoRotate: boolean;
  autoCenter: boolean;
  marginPt?: number;
}

/**
 * Computes how a single PDF page sits on a sheet for Scale mode.
 */
export function computeScalePlacement(
  input: ComputeScalePlacementInput
): ScalePlacement {
  const margin = input.marginPt ?? PRINTER_MARGIN_PT;
  const docLandscape = input.docWidth > input.docHeight;
  const sheetLandscape = input.sheetWidth > input.sheetHeight;
  const quarterTurn =
    input.autoRotate &&
    input.docWidth !== input.docHeight &&
    docLandscape !== sheetLandscape;

  const visW = quarterTurn ? input.docHeight : input.docWidth;
  const visH = quarterTurn ? input.docWidth : input.docHeight;

  const printableW = Math.max(36, input.sheetWidth - margin * 2);
  const printableH = Math.max(36, input.sheetHeight - margin * 2);

  let scale: number;
  if (input.scaleMode === 'fit') {
    scale = Math.min(printableW / visW, printableH / visH);
  } else if (input.scaleMode === 'shrink') {
    scale = Math.min(1, printableW / visW, printableH / visH);
  } else if (input.scaleMode === 'custom') {
    const pct = Math.min(400, Math.max(10, Number(input.customScalePct) || 100));
    scale = pct / 100;
  } else {
    scale = 1;
  }

  const drawnWidth = visW * scale;
  const drawnHeight = visH * scale;

  const offsetX = input.autoCenter
    ? (input.sheetWidth - drawnWidth) / 2
    : margin;
  const offsetTopY = input.autoCenter
    ? (input.sheetHeight - drawnHeight) / 2
    : margin;
  const offsetBottomY = input.autoCenter
    ? (input.sheetHeight - drawnHeight) / 2
    : input.sheetHeight - margin - drawnHeight;

  return {
    scale,
    quarterTurn,
    drawnWidth,
    drawnHeight,
    offsetX,
    offsetTopY,
    offsetBottomY,
  };
}

export interface PrintBuildConfig {
  pages: number[];
  paperSize: PrintPaperSize;
  choosePaperByPdf: boolean;
  orientation: PrintOrientation;
  handling: PrintHandlingMode;
  scaleMode: PrintScaleMode;
  customScalePct: number;
  autoRotate: boolean;
  autoCenter: boolean;
  pagesPerSheet: number;
  pageOrder: PrintPageOrder;
  printPageBorder: boolean;
  bookletSubset: PrintBookletSubset;
  printWhat: PrintWhatMode;
}

function getEffectivePageSize(
  page: { getSize(): { width: number; height: number }; getRotation(): { angle: number } }
): { width: number; height: number; rot: number } {
  const { width, height } = page.getSize();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  if (rot === 90 || rot === 270) {
    return { width: height, height: width, rot };
  }
  return { width, height, rot };
}

function drawEmbeddedRotated(
  targetPage: ReturnType<PDFDocument['addPage']>,
  embedded: Awaited<ReturnType<PDFDocument['embedPage']>>,
  bx: number,
  by: number,
  visW: number,
  visH: number,
  totalRot: number
): void {
  const rot = ((totalRot % 360) + 360) % 360;
  if (rot === 90) {
    targetPage.drawPage(embedded, {
      x: bx + visW,
      y: by,
      width: visH,
      height: visW,
      rotate: degrees(90),
    });
  } else if (rot === 180) {
    targetPage.drawPage(embedded, {
      x: bx + visW,
      y: by + visH,
      width: visW,
      height: visH,
      rotate: degrees(180),
    });
  } else if (rot === 270) {
    targetPage.drawPage(embedded, {
      x: bx,
      y: by + visH,
      width: visH,
      height: visW,
      rotate: degrees(270),
    });
  } else {
    targetPage.drawPage(embedded, {
      x: bx,
      y: by,
      width: visW,
      height: visH,
    });
  }
}

/**
 * Resolves paper size [width, height] in points for a sheet given orientation
 * and "Choose paper source by PDF page size".
 */
export function resolveSheetSize(
  paperSize: PrintPaperSize,
  orientation: PrintOrientation,
  firstDocSize: { width: number; height: number },
  handling: PrintHandlingMode,
  choosePaperByPdf = false
): [number, number] {
  if (handling === 'booklet') {
    const [short, long] = PAPER_POINTS[paperSize];
    return [long, short];
  }
  if (choosePaperByPdf && handling === 'scale') {
    const landscape =
      orientation === 'auto'
        ? firstDocSize.width > firstDocSize.height
        : orientation === 'landscape';
    const short = Math.min(firstDocSize.width, firstDocSize.height);
    const long = Math.max(firstDocSize.width, firstDocSize.height);
    return landscape ? [long, short] : [short, long];
  }
  const [short, long] = PAPER_POINTS[paperSize];
  const landscape =
    orientation === 'auto'
      ? firstDocSize.width > firstDocSize.height
      : orientation === 'landscape';
  return landscape ? [long, short] : [short, long];
}

/**
 * Builds an imposed vector PDF ready for silent printing through Chromium's PDF viewer.
 * Returns `null` when the source PDF is encrypted or cannot be processed by pdf-lib.
 */
export async function buildPrintPdf(
  sourceBytes: Uint8Array,
  config: PrintBuildConfig
): Promise<Uint8Array | null> {
  if (config.pages.length === 0) return null;

  const src = await PDFDocument.load(new Uint8Array(sourceBytes), {
    ignoreEncryption: true,
  });
  if (src.isEncrypted) return null;

  if (config.printWhat === 'flatten') {
    try {
      src.getForm().flatten();
    } catch {
      // PDFs without an AcroForm throw nothing critical; continue
    }
  } else if (config.printWhat === 'documentOnly') {
    for (const p of src.getPages()) {
      p.node.delete(PDFName.of('Annots'));
    }
  }

  const out = await PDFDocument.create();
  const srcPages = src.getPages();

  // Embed each unique requested page once so large files stay compact
  const uniquePages = Array.from(new Set(config.pages)).filter(
    (n) => n >= 1 && n <= srcPages.length
  );
  if (uniquePages.length === 0) return null;

  const embeddedMap = new Map<
    number,
    {
      embedded: Awaited<ReturnType<PDFDocument['embedPage']>>;
      width: number;
      height: number;
      rot: number;
    }
  >();
  for (const n of uniquePages) {
    const page = srcPages[n - 1];
    const info = getEffectivePageSize(page);
    const embedded = await out.embedPage(page);
    embeddedMap.set(n, {
      embedded,
      width: info.width,
      height: info.height,
      rot: info.rot,
    });
  }

  const firstInfo = embeddedMap.get(config.pages[0])!;
  const [defaultW, defaultH] = resolveSheetSize(
    config.paperSize,
    config.orientation,
    firstInfo,
    config.handling,
    false
  );

  if (config.handling === 'multiple') {
    const sheetLandscape = defaultW > defaultH;
    const grid = computeNupGrid(
      config.pages,
      config.pagesPerSheet,
      config.pageOrder,
      sheetLandscape
    );
    const margin = PRINTER_MARGIN_PT;
    const gap = 8;
    const usableW = Math.max(36, defaultW - margin * 2 - gap * (grid.cols - 1));
    const usableH = Math.max(36, defaultH - margin * 2 - gap * (grid.rows - 1));
    const cellW = usableW / grid.cols;
    const cellH = usableH / grid.rows;

    for (const sheetCells of grid.assignments) {
      const sheet = out.addPage([defaultW, defaultH]);
      for (let idx = 0; idx < sheetCells.length; idx++) {
        const pageNum = sheetCells[idx];
        if (!pageNum) continue;
        const item = embeddedMap.get(pageNum);
        if (!item) continue;

        const col = idx % grid.cols;
        const row = Math.floor(idx / grid.cols);
        const cellLeft = margin + col * (cellW + gap);
        const cellBottom = defaultH - margin - (row + 1) * cellH - row * gap;

        const quarterTurn =
          config.autoRotate &&
          item.width !== item.height &&
          (item.width > item.height) !== (cellW > cellH);
        const visW = quarterTurn ? item.height : item.width;
        const visH = quarterTurn ? item.width : item.height;
        const scale = Math.min(cellW / visW, cellH / visH);
        const drawnW = visW * scale;
        const drawnH = visH * scale;
        const bx = cellLeft + (cellW - drawnW) / 2;
        const by = cellBottom + (cellH - drawnH) / 2;

        drawEmbeddedRotated(
          sheet,
          item.embedded,
          bx,
          by,
          drawnW,
          drawnH,
          item.rot + (quarterTurn ? 90 : 0)
        );

        if (config.printPageBorder) {
          sheet.drawRectangle({
            x: bx,
            y: by,
            width: drawnW,
            height: drawnH,
            borderColor: rgb(0.35, 0.35, 0.35),
            borderWidth: 0.75,
          });
        }
      }
    }
    return await out.save();
  }

  if (config.handling === 'booklet') {
    const spreads = computeBookletSpreads(config.pages, config.bookletSubset);
    const margin = PRINTER_MARGIN_PT;
    const gap = 8;
    const halfW = Math.max(36, (defaultW - margin * 2 - gap) / 2);
    const halfH = Math.max(36, defaultH - margin * 2);

    for (const spread of spreads) {
      const sheet = out.addPage([defaultW, defaultH]);
      const halves: Array<{ pageNum: number | null; xStart: number }> = [
        { pageNum: spread.leftPage, xStart: margin },
        { pageNum: spread.rightPage, xStart: margin + halfW + gap },
      ];
      for (const half of halves) {
        if (!half.pageNum) continue;
        const item = embeddedMap.get(half.pageNum);
        if (!item) continue;
        const quarterTurn =
          config.autoRotate &&
          item.width !== item.height &&
          (item.width > item.height) !== (halfW > halfH);
        const visW = quarterTurn ? item.height : item.width;
        const visH = quarterTurn ? item.width : item.height;
        const scale = Math.min(halfW / visW, halfH / visH);
        const drawnW = visW * scale;
        const drawnH = visH * scale;
        const bx = half.xStart + (halfW - drawnW) / 2;
        const by = margin + (halfH - drawnH) / 2;

        drawEmbeddedRotated(
          sheet,
          item.embedded,
          bx,
          by,
          drawnW,
          drawnH,
          item.rot + (quarterTurn ? 90 : 0)
        );
      }
    }
    return await out.save();
  }

  // Standard Scale / Size mode (1 PDF page per sheet)
  for (const n of config.pages) {
    const item = embeddedMap.get(n);
    if (!item) continue;
    const [sheetW, sheetH] = config.choosePaperByPdf
      ? resolveSheetSize(config.paperSize, config.orientation, item, 'scale', true)
      : [defaultW, defaultH];
    const sheet = out.addPage([sheetW, sheetH]);
    const placement = computeScalePlacement({
      docWidth: item.width,
      docHeight: item.height,
      sheetWidth: sheetW,
      sheetHeight: sheetH,
      scaleMode: config.scaleMode,
      customScalePct: config.customScalePct,
      autoRotate: config.autoRotate,
      autoCenter: config.autoCenter,
    });
    drawEmbeddedRotated(
      sheet,
      item.embedded,
      placement.offsetX,
      placement.offsetBottomY,
      placement.drawnWidth,
      placement.drawnHeight,
      item.rot + (placement.quarterTurn ? 90 : 0)
    );
  }

  return await out.save();
}
