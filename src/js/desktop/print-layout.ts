import {
  degrees,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames,
  PDFRef,
  rgb,
} from 'pdf-lib';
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

function extractNumArray(arr: PDFArray, count: number): number[] | null {
  if (arr.size() < count) return null;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const item = arr.lookup(i);
    if (!(item instanceof PDFNumber)) return null;
    out.push(item.asNumber());
  }
  return out;
}

function resolveStreamDict(obj: unknown): PDFDict | null {
  if (obj instanceof PDFDict) return obj;
  if (
    obj !== null &&
    typeof obj === 'object' &&
    'dict' in (obj as Record<string, unknown>)
  ) {
    const dict = (obj as { dict: unknown }).dict;
    if (dict instanceof PDFDict) return dict;
  }
  return null;
}

function extractColorRgb(annot: PDFDict): [number, number, number] {
  const cObj = annot.lookup(PDFName.of('C'));
  if (!(cObj instanceof PDFArray)) return [0, 0, 0];
  const nums: number[] = [];
  for (let i = 0; i < cObj.size(); i++) {
    const item = cObj.lookup(i);
    if (item instanceof PDFNumber) nums.push(item.asNumber());
  }
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  if (nums.length >= 4) {
    const [c, m, y, k] = nums;
    return [
      clamp01((1 - c) * (1 - k)),
      clamp01((1 - m) * (1 - k)),
      clamp01((1 - y) * (1 - k)),
    ];
  }
  if (nums.length >= 3) {
    return [clamp01(nums[0]), clamp01(nums[1]), clamp01(nums[2])];
  }
  if (nums.length === 1) {
    const g = clamp01(nums[0]);
    return [g, g, g];
  }
  return [0, 0, 0];
}

function extractInkWidth(annot: PDFDict): number {
  const bs = annot.lookup(PDFName.of('BS'));
  if (bs instanceof PDFDict) {
    const w = bs.lookup(PDFName.of('W'));
    if (w instanceof PDFNumber && w.asNumber() > 0) return w.asNumber();
  }
  const border = annot.lookup(PDFName.of('Border'));
  if (border instanceof PDFArray && border.size() >= 3) {
    const w = border.lookup(2);
    if (w instanceof PDFNumber && w.asNumber() > 0) return w.asNumber();
  }
  return 2;
}

function drawInkListFallback(
  page: ReturnType<PDFDocument['addPage']>,
  annot: PDFDict
): boolean {
  const inkList = annot.lookup(PDFName.of('InkList'));
  if (!(inkList instanceof PDFArray) || inkList.size() === 0) return false;

  const [r, g, b] = extractColorRgb(annot);
  const lineWidth = extractInkWidth(annot);
  const ops: PDFOperator[] = [
    PDFOperator.of(PDFOperatorNames.PushGraphicsState),
    PDFOperator.of(PDFOperatorNames.SetLineCapStyle, [PDFNumber.of(1)]),
    PDFOperator.of(PDFOperatorNames.SetLineJoinStyle, [PDFNumber.of(1)]),
    PDFOperator.of(PDFOperatorNames.SetLineWidth, [PDFNumber.of(lineWidth)]),
    PDFOperator.of(PDFOperatorNames.StrokingColorRgb, [
      PDFNumber.of(r),
      PDFNumber.of(g),
      PDFNumber.of(b),
    ]),
  ];

  let hasStroke = false;
  for (let i = 0; i < inkList.size(); i++) {
    const strokeArr = inkList.lookup(i);
    if (!(strokeArr instanceof PDFArray) || strokeArr.size() < 2) continue;
    const pts: number[] = [];
    for (let j = 0; j < strokeArr.size(); j++) {
      const n = strokeArr.lookup(j);
      if (n instanceof PDFNumber) pts.push(n.asNumber());
    }
    if (pts.length < 2) continue;
    hasStroke = true;
    ops.push(
      PDFOperator.of(PDFOperatorNames.MoveTo, [
        PDFNumber.of(pts[0]),
        PDFNumber.of(pts[1]),
      ])
    );
    if (pts.length === 2) {
      ops.push(
        PDFOperator.of(PDFOperatorNames.LineTo, [
          PDFNumber.of(pts[0] + 0.01),
          PDFNumber.of(pts[1] + 0.01),
        ])
      );
    } else {
      for (let k = 2; k + 1 < pts.length; k += 2) {
        ops.push(
          PDFOperator.of(PDFOperatorNames.LineTo, [
            PDFNumber.of(pts[k]),
            PDFNumber.of(pts[k + 1]),
          ])
        );
      }
    }
    ops.push(PDFOperator.of(PDFOperatorNames.StrokePath));
  }

  if (!hasStroke) return false;
  ops.push(PDFOperator.of(PDFOperatorNames.PopGraphicsState));
  page.pushOperators(...ops);
  return true;
}

/**
 * Flattens form widgets and visible annotations (including iPad Pencil Ink
 * annotations with or without appearance streams/Print flags) directly into each
 * page's content stream so `embedPage()` preserves every signature & markup.
 */
export function flattenAnnotationsForPrint(pdfDoc: PDFDocument): void {
  try {
    pdfDoc.getForm().flatten();
  } catch {
    // PDFs without an AcroForm can ignore form flattening
  }

  for (const page of pdfDoc.getPages()) {
    const pageNode = page.node;
    const annotsArr = pageNode.Annots();
    if (!annotsArr) continue;

    const annotRefs = annotsArr.asArray();
    if (annotRefs.length === 0) continue;

    if (pageNode.Contents()) {
      const qStart = pdfDoc.context.register(pdfDoc.context.flateStream('q\n'));
      const qEnd = pdfDoc.context.register(pdfDoc.context.flateStream('\nQ\n'));
      pageNode.wrapContentStreams(qStart, qEnd);
    }

    for (const annotRef of annotRefs) {
      const annot = pdfDoc.context.lookup(annotRef);
      if (!(annot instanceof PDFDict)) continue;

      const subtype = annot.get(PDFName.of('Subtype'));
      const subtypeStr = subtype instanceof PDFName ? subtype.decodeText() : '';
      if (subtypeStr === 'Widget' || subtypeStr === 'Popup' || subtypeStr === 'Link') {
        continue;
      }

      const flagsObj = annot.get(PDFName.of('F'));
      const flags = flagsObj instanceof PDFNumber ? flagsObj.asNumber() : 0;
      // Bit 2 (0x02) = Hidden; ignore missing Print bit (0x04) since iPad/mobile markups often omit it.
      if (flags & 0x02) continue;

      let flattened = false;
      const apDict = annot.lookup(PDFName.of('AP'));
      const rectObj = annot.lookup(PDFName.of('Rect'));
      const rectNums =
        rectObj instanceof PDFArray ? extractNumArray(rectObj, 4) : null;

      if (apDict instanceof PDFDict && rectNums) {
        let normalAppRef = apDict.get(PDFName.of('N'));
        if (normalAppRef) {
          const normalApp = pdfDoc.context.lookup(normalAppRef);
          if (
            normalApp instanceof PDFDict &&
            !normalApp.has(PDFName.of('BBox'))
          ) {
            const as = annot.get(PDFName.of('AS'));
            if (as instanceof PDFName && normalApp.has(as)) {
              normalAppRef = normalApp.get(as)!;
            } else {
              normalAppRef = undefined;
            }
          }
        }

        if (normalAppRef) {
          const x1 = Math.min(rectNums[0], rectNums[2]);
          const y1 = Math.min(rectNums[1], rectNums[3]);
          const x2 = Math.max(rectNums[0], rectNums[2]);
          const y2 = Math.max(rectNums[1], rectNums[3]);

          if (x2 - x1 >= 0.001 && y2 - y1 >= 0.001) {
            const resolvedStream = pdfDoc.context.lookup(normalAppRef);
            const streamDict = resolveStreamDict(resolvedStream);
            if (streamDict) {
              let bbox = [0, 0, x2 - x1, y2 - y1];
              const bboxObj = streamDict.lookup(PDFName.of('BBox'));
              if (bboxObj instanceof PDFArray) {
                const parsedBBox = extractNumArray(bboxObj, 4);
                if (parsedBBox) bbox = parsedBBox;
              }

              let matrix = [1, 0, 0, 1, 0, 0];
              const matrixObj = streamDict.lookup(PDFName.of('Matrix'));
              if (matrixObj instanceof PDFArray) {
                const parsedMatrix = extractNumArray(matrixObj, 6);
                if (parsedMatrix) matrix = parsedMatrix;
              }

              const corners: Array<[number, number]> = [
                [bbox[0], bbox[1]],
                [bbox[2], bbox[1]],
                [bbox[0], bbox[3]],
                [bbox[2], bbox[3]],
              ];
              const txs = corners.map(
                ([px, py]) => matrix[0] * px + matrix[2] * py + matrix[4]
              );
              const tys = corners.map(
                ([px, py]) => matrix[1] * px + matrix[3] * py + matrix[5]
              );
              const ax1 = Math.min(...txs);
              const ax2 = Math.max(...txs);
              const ay1 = Math.min(...tys);
              const ay2 = Math.max(...tys);

              const bw = ax2 - ax1;
              const bh = ay2 - ay1;
              const sx = Math.abs(bw) > 0.001 ? (x2 - x1) / bw : 1;
              const sy = Math.abs(bh) > 0.001 ? (y2 - y1) / bh : 1;
              const tx = x1 - ax1 * sx;
              const ty = y1 - ay1 * sy;

              const appRef =
                normalAppRef instanceof PDFRef
                  ? normalAppRef
                  : pdfDoc.context.register(normalAppRef as PDFDict);
              const xObjKey = pageNode.newXObject('PrintAnnot', appRef);

              page.pushOperators(
                PDFOperator.of(PDFOperatorNames.PushGraphicsState),
                PDFOperator.of(PDFOperatorNames.ConcatTransformationMatrix, [
                  PDFNumber.of(sx),
                  PDFNumber.of(0),
                  PDFNumber.of(0),
                  PDFNumber.of(sy),
                  PDFNumber.of(tx),
                  PDFNumber.of(ty),
                ]),
                PDFOperator.of(PDFOperatorNames.DrawObject, [xObjKey]),
                PDFOperator.of(PDFOperatorNames.PopGraphicsState)
              );
              flattened = true;
            }
          }
        }
      }

      if (!flattened && subtypeStr === 'Ink') {
        drawInkListFallback(page, annot);
      }
    }

    pageNode.delete(PDFName.of('Annots'));
  }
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

  if (config.printWhat === 'documentOnly') {
    for (const p of src.getPages()) {
      p.node.delete(PDFName.of('Annots'));
    }
  } else {
    flattenAnnotationsForPrint(src);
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
