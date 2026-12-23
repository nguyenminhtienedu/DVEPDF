import * as XLSX from 'xlsx';
import Tesseract from 'tesseract.js';
import type { PyMuPDFInstance, OcrWord } from '@/types';
import { getPDFDocument, readFileAsArrayBuffer } from './helpers.js';
import { parseHocrDocument, scaleOcrPageToPdfPoints } from './hocr-transform.js';
import { createConfiguredTesseractWorker } from './tesseract-runtime.js';
import { resolveConfiguredTesseractAvailableLanguages } from './tesseract-language-availability.js';
import { hasBrokenVietnameseEncoding } from './pdf-to-docx.js';
import {
  decodeMuPdfSpacePlaceholders,
  repairPdfVietnameseFonts,
} from './pdf-vietnamese-repair.js';

export type TableDetectionStrategy = 'auto' | 'lines' | 'text';
export type ExcelSheetLayout = 'per-table' | 'per-page' | 'single-sheet';

export interface WordBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  text: string;
}

export interface ExtractedTable {
  page: number;
  rows: string[][];
  rowCount: number;
  colCount: number;
  markdown: string;
  source: 'lines' | 'text' | 'ocr-grid' | 'ocr-text';
}

export interface ExtractTablesOptions {
  strategy?: TableDetectionStrategy;
  ocrScannedPages?: boolean;
  onProgress?: (message: string) => void;
}

const MIN_PAGE_TEXT_CHARS = 15;
const SCAN_OCR_SCALE = 2.5;

function ocrLanguages(): string {
  const available = resolveConfiguredTesseractAvailableLanguages();
  if (!available || available.includes('vie')) return 'vie';
  return available[0] || 'eng';
}

/** Trim whitespace and drop leading/trailing empty rows and completely empty columns. */
export function normalizeTableRows(rawRows: (string | null | undefined)[][]): string[][] {
  const cleaned = rawRows
    .map((row) =>
      row.map((cell) =>
        String(cell ?? '')
          .replace(/\r\n?/g, '\n')
          .replace(/[ \t]+/g, ' ')
          .replace(/ *\n */g, '\n')
          .trim()
      )
    )
    .filter((row) => row.some((cell) => cell.length > 0));

  if (cleaned.length === 0) return [];

  const maxCols = cleaned.reduce((m, r) => Math.max(m, r.length), 0);
  const nonEmptyCols: number[] = [];
  for (let c = 0; c < maxCols; c++) {
    if (cleaned.some((r) => (r[c] ?? '').length > 0)) {
      nonEmptyCols.push(c);
    }
  }
  if (nonEmptyCols.length === 0) return [];

  return cleaned.map((row) => nonEmptyCols.map((c) => row[c] ?? ''));
}

export function rowsToMarkdown(rows: string[][]): string {
  if (rows.length === 0) return '';
  const escape = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
  const header = `| ${rows[0].map(escape).join(' | ')} |`;
  const sep = `| ${rows[0].map(() => '---').join(' | ')} |`;
  const body = rows.slice(1).map((r) => `| ${r.map(escape).join(' | ')} |`);
  return [header, sep, ...body].join('\n');
}

/**
 * Convert raw word bounding boxes into table(s) by grouping words into lines,
 * merging closely-spaced words into cell phrases (preventing Vietnamese words
 * from being split mid-word across columns), and clustering X columns across
 * aligned multi-column rows.
 */
export function extractBorderlessTablesFromWords(words: WordBox[]): string[][][] {
  const valid = words.filter(
    (w) =>
      w.text.trim().length > 0 &&
      Number.isFinite(w.x0) &&
      Number.isFinite(w.x1) &&
      Number.isFinite(w.y0) &&
      Number.isFinite(w.y1)
  );
  if (valid.length < 4) return [];

  // Estimate median glyph height to adapt tolerances to font size
  const heights = valid
    .map((w) => Math.max(4, w.y1 - w.y0))
    .sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length / 2)] || 10;
  const lineTol = Math.max(3, medianH * 0.5);

  const sorted = [...valid].sort(
    (a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2 || a.x0 - b.x0
  );

  // Group into visual lines
  const lines: Array<{ y: number; h: number; words: WordBox[] }> = [];
  for (const w of sorted) {
    const cy = (w.y0 + w.y1) / 2;
    const h = Math.max(4, w.y1 - w.y0);
    const last = lines[lines.length - 1];
    if (last && Math.abs(cy - last.y) <= Math.max(lineTol, last.h * 0.5)) {
      last.words.push(w);
      last.y =
        last.words.reduce((s, item) => s + (item.y0 + item.y1) / 2, 0) /
        last.words.length;
      last.h = Math.max(last.h, h);
    } else {
      lines.push({ y: cy, h, words: [w] });
    }
  }

  // Compute typical inter-word space within phrases (smaller gaps)
  const smallGaps: number[] = [];
  for (const line of lines) {
    line.words.sort((a, b) => a.x0 - b.x0);
    for (let i = 1; i < line.words.length; i++) {
      const gap = line.words[i].x0 - line.words[i - 1].x1;
      if (gap >= 0 && gap <= line.h * 1.1) {
        smallGaps.push(gap);
      }
    }
  }
  smallGaps.sort((a, b) => a - b);
  const wordSpace =
    smallGaps.length > 0
      ? smallGaps[Math.floor(smallGaps.length * 0.65)]
      : medianH * 0.35;
  const colSplitGap = Math.max(medianH * 1.15, wordSpace * 2.6, 8);

  // Turn each line into horizontal phrase segments
  interface Phrase {
    x0: number;
    x1: number;
    text: string;
  }
  const linePhrases: Array<{ y: number; h: number; phrases: Phrase[] }> = [];
  for (const line of lines) {
    const phrases: Phrase[] = [];
    for (const w of line.words) {
      const prev = phrases[phrases.length - 1];
      if (prev && w.x0 - prev.x1 <= colSplitGap) {
        prev.x1 = Math.max(prev.x1, w.x1);
        prev.text = `${prev.text} ${w.text.trim()}`;
      } else {
        phrases.push({ x0: w.x0, x1: w.x1, text: w.text.trim() });
      }
    }
    if (phrases.length > 0) {
      linePhrases.push({ y: line.y, h: line.h, phrases });
    }
  }

  // Group contiguous multi-column rows (allowing brief 1-line gaps with >= 1 phrase
  // inside a table block if X aligns with existing columns)
  const blocks: Array<typeof linePhrases> = [];
  let current: typeof linePhrases = [];
  for (let i = 0; i < linePhrases.length; i++) {
    const lp = linePhrases[i];
    const next = linePhrases[i + 1];
    const prev = current[current.length - 1];
    const maxVerticalGap = medianH * 4.5;
    const isTooFar = prev ? lp.y - prev.y > maxVerticalGap : false;

    if (lp.phrases.length >= 2) {
      if (isTooFar && current.length > 0) {
        blocks.push(current);
        current = [];
      }
      current.push(lp);
    } else if (
      current.length >= 2 &&
      !isTooFar &&
      next &&
      next.phrases.length >= 2 &&
      next.y - lp.y <= maxVerticalGap
    ) {
      // Wrapped cell line inside an ongoing table
      current.push(lp);
    } else {
      if (current.length > 0) {
        blocks.push(current);
        current = [];
      }
    }
  }
  if (current.length > 0) blocks.push(current);

  const tables: string[][][] = [];

  for (const block of blocks) {
    const multiColRows = block.filter((r) => r.phrases.length >= 2);
    if (multiColRows.length < 2) continue;

    // Discover column intervals by merging overlapping phrase X ranges from multi-col lines
    const intervals: Array<{ x0: number; x1: number }> = [];
    const allPhrases = multiColRows
      .flatMap((r) => r.phrases)
      .sort((a, b) => a.x0 - b.x0);

    for (const p of allPhrases) {
      // Match an existing column if centers/edges overlap meaningfully or are very close
      const match = intervals.find((col) => {
        const overlap = Math.min(col.x1, p.x1) - Math.max(col.x0, p.x0);
        const colW = col.x1 - col.x0;
        const pW = p.x1 - p.x0;
        return (
          overlap > Math.min(colW, pW) * 0.25 ||
          Math.abs(col.x0 - p.x0) <= medianH * 0.8
        );
      });
      if (match) {
        // Only merge if merging wouldn't span across another column in the same row
        const sameRowConflict = multiColRows.some((r) => {
          const hasCol = r.phrases.some(
            (rp) => rp !== p && rp.x0 >= match.x0 - 2 && rp.x1 <= match.x1 + 2
          );
          return hasCol && r.phrases.includes(p);
        });
        if (!sameRowConflict) {
          match.x0 = Math.min(match.x0, p.x0);
          match.x1 = Math.max(match.x1, p.x1);
          continue;
        }
      }
      intervals.push({ x0: p.x0, x1: p.x1 });
    }

    intervals.sort((a, b) => a.x0 - b.x0);
    // Merge adjacent intervals that never co-occur in any single row
    const cols: Array<{ x0: number; x1: number }> = [];
    for (const iv of intervals) {
      const prev = cols[cols.length - 1];
      if (!prev) {
        cols.push({ ...iv });
        continue;
      }
      const overlaps = prev.x1 + medianH * 0.4 >= iv.x0;
      const coOccurs = multiColRows.some(
        (r) =>
          r.phrases.some(
            (rp) => Math.min(rp.x1, prev.x1) - Math.max(rp.x0, prev.x0) > 0
          ) &&
          r.phrases.some(
            (rp) => Math.min(rp.x1, iv.x1) - Math.max(rp.x0, iv.x0) > 0
          )
      );
      if (overlaps && !coOccurs) {
        prev.x1 = Math.max(prev.x1, iv.x1);
      } else {
        cols.push({ ...iv });
      }
    }

    if (cols.length < 2) continue;

    const rawRows: string[][] = [];
    for (const row of block) {
      const cells = new Array<string>(cols.length).fill('');
      for (const p of row.phrases) {
        let bestIdx = 0;
        let bestScore = -Infinity;
        const pMid = (p.x0 + p.x1) / 2;
        for (let c = 0; c < cols.length; c++) {
          const overlap = Math.min(cols[c].x1, p.x1) - Math.max(cols[c].x0, p.x0);
          const dist = Math.abs((cols[c].x0 + cols[c].x1) / 2 - pMid);
          const score = overlap > 0 ? overlap + 1000 - dist * 0.01 : -dist;
          if (score > bestScore) {
            bestScore = score;
            bestIdx = c;
          }
        }
        cells[bestIdx] = cells[bestIdx] ? `${cells[bestIdx]} ${p.text}` : p.text;
      }
      // If a continuation line has text only in 1-2 middle columns and previous row exists,
      // append as wrapped text rather than emitting a sparse extra row
      const nonEmptyIndices = cells
        .map((v, idx) => (v ? idx : -1))
        .filter((idx) => idx >= 0);
      if (
        row.phrases.length === 1 &&
        rawRows.length > 0 &&
        nonEmptyIndices.length === 1 &&
        nonEmptyIndices[0] > 0 &&
        rawRows[rawRows.length - 1][0] !== ''
      ) {
        const cIdx = nonEmptyIndices[0];
        rawRows[rawRows.length - 1][cIdx] = rawRows[rawRows.length - 1][cIdx]
          ? `${rawRows[rawRows.length - 1][cIdx]}\n${cells[cIdx]}`
          : cells[cIdx];
      } else {
        rawRows.push(cells);
      }
    }

    const normalized = normalizeTableRows(rawRows);
    if (normalized.length >= 2 && normalized[0].length >= 2) {
      const colCount = normalized[0].length;
      const totalCells = normalized.length * colCount;
      const filledCells = normalized.reduce(
        (sum, r) => sum + r.filter((c) => c.length > 0).length,
        0
      );
      const density = totalCells > 0 ? filledCells / totalCells : 0;
      const bulletRows = normalized.filter(
        (r) =>
          /^[-–—•*+]+$/.test(r[0]) &&
          r.slice(1).filter((c) => c.length > 0).length <= 1
      ).length;

      // Reject sparse prose-list blocks misclassified as wide tables
      if (bulletRows >= normalized.length * 0.4) continue;
      if (colCount >= 5 && density < 0.35) continue;

      tables.push(normalized);
    }
  }

  return tables;
}

/**
 * Detect grid line boundaries (horizontal & vertical runs of dark pixels) on a
 * rendered scanned page canvas so bordered scanned tables stay cleanly aligned.
 */
export function detectScanGridBoundaries(
  imageData: ImageData,
  pageWidthPts: number,
  pageHeightPts: number
): { colsPts: number[]; rowsPts: number[] } | null {
  const { width: W, height: H, data } = imageData;
  if (W < 100 || H < 100) return null;

  const isDark = (x: number, y: number): boolean => {
    const idx = (y * W + x) * 4;
    return data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114 < 175;
  };

  const minHRun = Math.max(80, Math.floor(W * 0.22));
  const hLines: Array<{ y: number; x0: number; x1: number }> = [];

  for (let y = 0; y < H; y++) {
    let runStart = -1;
    let gap = 0;
    for (let x = 0; x < W; x++) {
      if (isDark(x, y)) {
        if (runStart < 0) runStart = x;
        gap = 0;
      } else if (runStart >= 0) {
        gap++;
        if (gap > 3) {
          const runEnd = x - gap;
          if (runEnd - runStart >= minHRun) {
            hLines.push({ y, x0: runStart, x1: runEnd });
          }
          runStart = -1;
          gap = 0;
        }
      }
    }
    if (runStart >= 0 && W - 1 - runStart >= minHRun) {
      hLines.push({ y, x0: runStart, x1: W - 1 });
    }
  }

  if (hLines.length < 3) return null;

  // Cluster consecutive y lines that belong to the same thick horizontal line
  const mergedH: Array<{ y: number; x0: number; x1: number }> = [];
  for (const hl of hLines) {
    const prev = mergedH[mergedH.length - 1];
    if (prev && hl.y - prev.y <= 5 && Math.min(prev.x1, hl.x1) > Math.max(prev.x0, hl.x0)) {
      prev.y = (prev.y + hl.y) / 2;
      prev.x0 = Math.min(prev.x0, hl.x0);
      prev.x1 = Math.max(prev.x1, hl.x1);
    } else {
      mergedH.push({ ...hl });
    }
  }

  if (mergedH.length < 3) return null;

  // Restrict vertical scan around the span of horizontal lines
  const gridYMin = Math.max(0, Math.floor(mergedH[0].y) - 5);
  const gridYMax = Math.min(H - 1, Math.ceil(mergedH[mergedH.length - 1].y) + 5);
  const minVRun = Math.max(40, Math.floor((gridYMax - gridYMin) * 0.15));

  const vCoords: number[] = [];
  for (let x = 0; x < W; x++) {
    let run = 0;
    let maxRun = 0;
    let gap = 0;
    for (let y = gridYMin; y <= gridYMax; y++) {
      if (isDark(x, y)) {
        run++;
        gap = 0;
        if (run > maxRun) maxRun = run;
      } else {
        gap++;
        if (gap > 3) {
          run = 0;
          gap = 0;
        }
      }
    }
    if (maxRun >= minVRun) vCoords.push(x);
  }

  const mergedV: number[] = [];
  for (const x of vCoords) {
    const prev = mergedV[mergedV.length - 1];
    if (prev !== undefined && x - prev <= 5) {
      mergedV[mergedV.length - 1] = (prev + x) / 2;
    } else {
      mergedV.push(x);
    }
  }

  if (mergedV.length < 3) return null;

  const sx = pageWidthPts / W;
  const sy = pageHeightPts / H;
  const rowYs = Array.from(new Set(mergedH.map((h) => Math.round(h.y))))
    .sort((a, b) => a - b)
    .map((y) => y * sy);
  const colXs = mergedV.sort((a, b) => a - b).map((x) => x * sx);

  // Deduplicate close coordinates in PDF points
  const dedupePts = (vals: number[], minDelta = 6): number[] => {
    const out: number[] = [];
    for (const v of vals) {
      if (out.length === 0 || v - out[out.length - 1] >= minDelta) {
        out.push(v);
      }
    }
    return out;
  };

  const rowsPts = dedupePts(rowYs, 6);
  const colsPts = dedupePts(colXs, 8);
  if (rowsPts.length < 3 || colsPts.length < 3) return null;
  return { colsPts, rowsPts };
}

function buildGridTableFromWords(
  words: WordBox[],
  colsPts: number[],
  rowsPts: number[]
): string[][] {
  const numRows = rowsPts.length - 1;
  const numCols = colsPts.length - 1;
  const cellWords: WordBox[][][] = Array.from({ length: numRows }, () =>
    Array.from({ length: numCols }, (): WordBox[] => [])
  );

  for (const w of words) {
    const cx = (w.x0 + w.x1) / 2;
    const cy = (w.y0 + w.y1) / 2;
    let rIdx = -1;
    let cIdx = -1;
    for (let r = 0; r < numRows; r++) {
      if (cy >= rowsPts[r] - 2 && cy <= rowsPts[r + 1] + 2) {
        rIdx = r;
        break;
      }
    }
    for (let c = 0; c < numCols; c++) {
      if (cx >= colsPts[c] - 2 && cx <= colsPts[c + 1] + 2) {
        cIdx = c;
        break;
      }
    }
    if (rIdx >= 0 && cIdx >= 0) {
      cellWords[rIdx][cIdx].push(w);
    }
  }

  const rawRows: string[][] = [];
  for (let r = 0; r < numRows; r++) {
    const row: string[] = [];
    for (let c = 0; c < numCols; c++) {
      const ws = cellWords[r][c];
      if (ws.length === 0) {
        row.push('');
        continue;
      }
      ws.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
      const heights = ws.map((w) => Math.max(4, w.y1 - w.y0));
      const medH = heights.sort((a, b) => a - b)[Math.floor(heights.length / 2)] || 8;
      // Join words on same line with spaces, different lines with newlines
      const lines: WordBox[][] = [];
      for (const w of ws) {
        const last = lines[lines.length - 1];
        const cy = (w.y0 + w.y1) / 2;
        if (
          last &&
          Math.abs(cy - (last[0].y0 + last[0].y1) / 2) <= medH * 0.6
        ) {
          last.push(w);
        } else {
          lines.push([w]);
        }
      }
      row.push(
        lines
          .map((l) =>
            l
              .sort((a, b) => a.x0 - b.x0)
              .map((w) => w.text.trim())
              .join(' ')
          )
          .join('\n')
      );
    }
    rawRows.push(row);
  }

  return normalizeTableRows(rawRows);
}

/** Extract tables from a PDF file using layered strategies + OCR fallback for scan pages. */
export async function extractTablesFromPdf(
  pymupdf: PyMuPDFInstance,
  file: File,
  options: ExtractTablesOptions = {}
): Promise<ExtractedTable[]> {
  const strategy = options.strategy ?? 'auto';
  const ocrScanned = options.ocrScannedPages ?? true;
  const onProgress = options.onProgress;

  // Repair broken Vietnamese /ToUnicode CMaps + apply MuPDF space fix before parsing
  const rawBuffer = (await readFileAsArrayBuffer(file)) as ArrayBuffer;
  const rawBytes = new Uint8Array(rawBuffer);
  const repaired = await repairPdfVietnameseFonts(rawBytes, {
    encodeMuPdfSpaces: true,
  });
  const workingFile =
    repaired.bytes !== rawBytes
      ? new File([repaired.bytes as BlobPart], file.name, {
          type: 'application/pdf',
        })
      : file;
  const decodeCell = (s: string | null | undefined): string => {
    if (s == null) return '';
    const text = String(s);
    const decoded = repaired.remappedSpaces
      ? decodeMuPdfSpacePlaceholders(text)
      : text;
    return decoded
      .replace(/[\uF02A\uF02D\uF076\uF0A7\uF0B7\uF0D8\uF0FC]/g, (ch) =>
        ch === '\uF02D' ? '–' : ch === '\uF0B7' ? '•' : ''
      )
      .normalize('NFC');
  };
  const decodeRows = (rows: (string | null | undefined)[][]): string[][] =>
    rows.map((r) => r.map(decodeCell));

  const doc = await pymupdf.open(workingFile);
  const allTables: ExtractedTable[] = [];
  const scannedPageNums: number[] = [];

  try {
    const pageCount = doc.pageCount;

    for (let i = 0; i < pageCount; i++) {
      onProgress?.(`Đang quét bảng trang ${i + 1}/${pageCount}...`);
      const page = doc.getPage(i);
      const rawTextWithSpaces = decodeCell(String(page.getText('text') ?? ''));
      const rawText = rawTextWithSpaces.replace(/\s+/g, '');
      const hasDigitalText = rawText.length >= MIN_PAGE_TEXT_CHARS;
      const brokenVietnamese =
        hasDigitalText && hasBrokenVietnameseEncoding(rawTextWithSpaces);

      if (brokenVietnamese && ocrScanned && strategy !== 'lines') {
        scannedPageNums.push(i + 1);
        continue;
      }

      const pageTables: ExtractedTable[] = [];

      // Layer 1: Vector lines detection
      if (strategy === 'auto' || strategy === 'lines') {
        const strictOrLines = page.findTables();
        for (const tbl of strictOrLines) {
          const rows = normalizeTableRows(decodeRows(tbl.rows));
          if (rows.length >= 2 && rows[0].length >= 2) {
            pageTables.push({
              page: i + 1,
              rows,
              rowCount: rows.length,
              colCount: rows[0].length,
              markdown: rowsToMarkdown(rows),
              source: 'lines',
            });
          }
        }
      }

      // Layer 2: Borderless / horizontal-only digital text tables
      if (
        pageTables.length === 0 &&
        hasDigitalText &&
        (strategy === 'auto' || strategy === 'text')
      ) {
        const rawWords = page.getText('words') as unknown;
        const wordBoxes: WordBox[] = Array.isArray(rawWords)
          ? rawWords
              .filter(
                (item): item is [number, number, number, number, string] =>
                  Array.isArray(item) && item.length >= 5
              )
              .map(([x0, y0, x1, y1, text]) => ({
                x0: Number(x0),
                y0: Number(y0),
                x1: Number(x1),
                y1: Number(y1),
                text: decodeCell(String(text)),
              }))
          : [];

        const inferred = extractBorderlessTablesFromWords(wordBoxes);
        for (const rows of inferred) {
          pageTables.push({
            page: i + 1,
            rows,
            rowCount: rows.length,
            colCount: rows[0].length,
            markdown: rowsToMarkdown(rows),
            source: 'text',
          });
        }
      }

      if (pageTables.length > 0) {
        allTables.push(...pageTables);
      } else if (!hasDigitalText && ocrScanned && strategy !== 'lines') {
        scannedPageNums.push(i + 1);
      }
    }
  } finally {
    doc.close();
  }

  // Layer 3: OCR scanned pages that had no digital text
  if (scannedPageNums.length > 0) {
    const pdfJsDoc = await getPDFDocument({ data: rawBuffer.slice(0) }).promise;
    const worker = await createConfiguredTesseractWorker(ocrLanguages(), 1);
    try {
      await worker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.AUTO });
      for (let idx = 0; idx < scannedPageNums.length; idx++) {
        const pageNum = scannedPageNums[idx];
        onProgress?.(
          `Đang nhận dạng bảng trên trang scan ${pageNum} (${idx + 1}/${scannedPageNums.length})...`
        );
        const pdfPage = await pdfJsDoc.getPage(pageNum);
        const canvas = document.createElement('canvas');
        try {
          const viewport = pdfPage.getViewport({ scale: SCAN_OCR_SCALE });
          const baseSize = pdfPage.getViewport({ scale: 1 });
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;

          await pdfPage.render({ canvasContext: ctx, viewport, canvas }).promise;
          const grid = detectScanGridBoundaries(
            ctx.getImageData(0, 0, canvas.width, canvas.height),
            baseSize.width,
            baseSize.height
          );
          const result = await worker.recognize(canvas, {}, { hocr: true });
          const hocr = result.data.hocr ?? '';
          if (!hocr) continue;

          const ocrPage = parseHocrDocument(hocr);
          scaleOcrPageToPdfPoints(ocrPage, baseSize.width, baseSize.height);
          const words: WordBox[] = ocrPage.lines.flatMap((line) =>
            line.words.map((w: OcrWord) => ({
              x0: w.bbox.x0,
              y0: w.bbox.y0,
              x1: w.bbox.x1,
              y1: w.bbox.y1,
              text: w.text,
            }))
          );

          if (grid) {
            const gridRows = buildGridTableFromWords(
              words,
              grid.colsPts,
              grid.rowsPts
            );
            if (gridRows.length >= 2 && gridRows[0].length >= 2) {
              allTables.push({
                page: pageNum,
                rows: gridRows,
                rowCount: gridRows.length,
                colCount: gridRows[0].length,
                markdown: rowsToMarkdown(gridRows),
                source: 'ocr-grid',
              });
              continue;
            }
          }

          const inferred = extractBorderlessTablesFromWords(words);
          for (const rows of inferred) {
            allTables.push({
              page: pageNum,
              rows,
              rowCount: rows.length,
              colCount: rows[0].length,
              markdown: rowsToMarkdown(rows),
              source: 'ocr-text',
            });
          }
        } finally {
          canvas.width = 0;
          canvas.height = 0;
          pdfPage.cleanup();
        }
      }
    } finally {
      await worker.terminate();
      await pdfJsDoc.destroy();
    }
  }

  return allTables.sort((a, b) => a.page - b.page);
}

/** Build a sanitized, guaranteed-unique Excel worksheet name (<= 31 chars). */
export function makeUniqueSheetName(
  desired: string,
  used: Set<string>
): string {
  const sanitized =
    desired
      .replace(/[\\/?*[\]:]/g, '-')
      .replace(/^'+|'+$/g, '')
      .trim() || 'Sheet';

  let candidate = sanitized.slice(0, 31);
  let counter = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${counter++})`;
    candidate = sanitized.slice(0, Math.max(1, 31 - suffix.length)) + suffix;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function sheetFromRows(rows: string[][]): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const colCount = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const widths: XLSX.ColInfo[] = [];
  for (let c = 0; c < colCount; c++) {
    let maxLen = 8;
    for (const row of rows) {
      const cell = row[c] ?? '';
      for (const part of cell.split('\n')) {
        if (part.length + 2 > maxLen) maxLen = part.length + 2;
      }
    }
    widths.push({ wch: Math.min(60, maxLen) });
  }
  ws['!cols'] = widths;
  return ws;
}

export function buildExcelBlob(
  tables: ExtractedTable[],
  layout: ExcelSheetLayout = 'per-table'
): Blob {
  const workbook = XLSX.utils.book_new();
  const usedNames = new Set<string>();

  if (layout === 'single-sheet') {
    const combined: string[][] = [];
    tables.forEach((tbl, idx) => {
      if (idx > 0) combined.push([]);
      combined.push(...tbl.rows);
    });
    const ws = sheetFromRows(combined);
    XLSX.utils.book_append_sheet(
      workbook,
      ws,
      makeUniqueSheetName('Tables', usedNames)
    );
  } else if (layout === 'per-page') {
    const byPage = new Map<number, ExtractedTable[]>();
    for (const tbl of tables) {
      const list = byPage.get(tbl.page) ?? [];
      list.push(tbl);
      byPage.set(tbl.page, list);
    }
    for (const [page, list] of byPage.entries()) {
      const combined: string[][] = [];
      list.forEach((tbl, idx) => {
        if (idx > 0) combined.push([]);
        combined.push(...tbl.rows);
      });
      const ws = sheetFromRows(combined);
      XLSX.utils.book_append_sheet(
        workbook,
        ws,
        makeUniqueSheetName(`Trang ${page}`, usedNames)
      );
    }
  } else {
    tables.forEach((tbl, idx) => {
      const desired =
        tables.length === 1
          ? 'Bang 1'
          : `Bang ${idx + 1} (T${tbl.page})`;
      const ws = sheetFromRows(tbl.rows);
      XLSX.utils.book_append_sheet(
        workbook,
        ws,
        makeUniqueSheetName(desired, usedNames)
      );
    });
  }

  const xlsxData = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  return new Blob([xlsxData], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function tableRowsToCsv(rows: (string | null | undefined)[][]): string {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const cellStr = String(cell ?? '');
          if (
            cellStr.includes(',') ||
            cellStr.includes('"') ||
            cellStr.includes('\n') ||
            cellStr.includes('\r')
          ) {
            return `"${cellStr.replace(/"/g, '""')}"`;
          }
          return cellStr;
        })
        .join(',')
    )
    .join('\r\n');
}

/** Build a CSV Blob with UTF-8 BOM so Microsoft Excel reads Vietnamese cleanly. */
export function buildCsvBlob(tables: ExtractedTable[]): Blob {
  const allRows: string[][] = [];
  tables.forEach((tbl, idx) => {
    if (idx > 0) allRows.push([]);
    allRows.push(...tbl.rows);
  });
  const csvContent = '\uFEFF' + tableRowsToCsv(allRows);
  return new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
}
