import Tesseract from 'tesseract.js';
import { PDFDocument, StandardFonts, rgb, PDFFont, degrees } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { getFontForLanguage } from './font-loader.js';
import { languageToFontFamily } from '../config/font-mappings.js';
import { OcrPage, OcrLine } from '@/types';
import {
  parseHocrDocument,
  calculateWordTransform,
  calculateSpaceTransform,
  scaleOcrPageToPdfPoints,
} from './hocr-transform.js';
import { getPDFDocument } from './helpers.js';
import { loadPdfDocument } from './load-pdf-document.js';
import { createConfiguredTesseractWorker } from './tesseract-runtime.js';
import { detectScanGridBoundaries } from './pdf-tables.js';

export interface OcrOptions {
  language: string;
  resolution: number;
  binarize: boolean;
  whitelist: string;
  embedFullFonts?: boolean;
  psm?: Tesseract.PSM;
  perPageTimeoutMs?: number;
  /**
   * Build pages that hold only the recognized text, drawn visibly line by
   * line, instead of the scan with a hidden text layer. Meant as input for
   * a text-based conversion such as PDF to Word.
   */
  textOnly?: boolean;
  /** Restrict OCR to specific 1-based page numbers (default: all pages). */
  pageNumbers?: number[];
  onProgress?: (status: string, progress: number) => void;
}

export interface OcrWarning {
  page: number;
  kind: 'recognize-timeout' | 'recognize-error' | 'draw-error' | 'page-error';
  message: string;
}

export interface OcrResult {
  pdfBytes: Uint8Array;
  pdfDoc: PDFDocument;
  fullText: string;
  pageTexts: string[];
  warnings: OcrWarning[];
}

function binarizeCanvas(ctx: CanvasRenderingContext2D) {
  const imageData = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  const data = imageData.data;
  for (let i = 0; i < data.length; i += 4) {
    const brightness =
      0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const color = brightness > 128 ? 255 : 0;
    data[i] = data[i + 1] = data[i + 2] = color;
  }
  ctx.putImageData(imageData, 0, 0);
}

function drawOcrTextLayer(
  page: ReturnType<typeof PDFDocument.prototype.addPage>,
  ocrPage: OcrPage,
  pageHeight: number,
  primaryFont: PDFFont,
  latinFont: PDFFont
): { droppedWords: number; droppedSpaces: number } {
  let droppedWords = 0;
  let droppedSpaces = 0;
  ocrPage.lines.forEach(function (line: OcrLine) {
    const words =
      line.direction === 'rtl' ? [...line.words].reverse() : line.words;
    const lineRotation = degrees(
      -line.textangle + Math.atan(line.baseline.slope) * (180 / Math.PI)
    );

    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const text = word.text.replace(/[\p{Cc}\p{Cf}]/gu, '');

      if (!text.trim()) continue;

      const hasNonLatin = /[^\p{ASCII}]/u.test(text);
      const font = hasNonLatin ? primaryFont : latinFont;

      if (!font) {
        droppedWords++;
        continue;
      }

      const transform = calculateWordTransform(
        word,
        line,
        pageHeight,
        (txt: string, size: number) => {
          try {
            return font.widthOfTextAtSize(txt, size);
          } catch {
            return 0;
          }
        }
      );

      if (transform.fontSize <= 0) continue;

      try {
        page.drawText(text, {
          x: transform.x,
          y: transform.y,
          font,
          size: transform.fontSize,
          color: rgb(0, 0, 0),
          opacity: 0,
          rotate: lineRotation,
        });
      } catch {
        droppedWords++;
      }

      if (line.injectWordBreaks && i < words.length - 1) {
        const nextWord = words[i + 1];
        const spaceTransform = calculateSpaceTransform(
          word,
          nextWord,
          line,
          pageHeight,
          (size: number) => {
            try {
              return font.widthOfTextAtSize(' ', size);
            } catch {
              return 0;
            }
          }
        );

        if (spaceTransform && spaceTransform.horizontalScale > 0.1) {
          try {
            page.drawText(' ', {
              x: spaceTransform.x,
              y: spaceTransform.y,
              font,
              size: spaceTransform.fontSize,
              color: rgb(0, 0, 0),
              opacity: 0,
              rotate: lineRotation,
            });
          } catch {
            droppedSpaces++;
          }
        }
      }
    }
  });
  return { droppedWords, droppedSpaces };
}

// Share of a line's height that lies below the baseline (descenders).
const DESCENT_RATIO = 0.22;
const MIN_TEXT_SIZE = 4;

/**
 * Draws each recognized line segment cleanly so columns and table cells remain
 * separated and bounding boxes do not overlap (preventing pdf2docx from dropping
 * lines due to overlap).
 */
function drawOcrTextLines(
  page: ReturnType<typeof PDFDocument.prototype.addPage>,
  ocrPage: OcrPage,
  pageHeight: number,
  primaryFont: PDFFont,
  latinFont: PDFFont
): number {
  let droppedLines = 0;
  for (const line of ocrPage.lines) {
    const cleanWords = line.words
      .map((word) => ({
        text: word.text.replace(/[\p{Cc}\p{Cf}]/gu, '').trim(),
        bbox: word.bbox,
      }))
      .filter((w) => Boolean(w.text));
    if (cleanWords.length === 0) continue;

    cleanWords.sort((a, b) => a.bbox.x0 - b.bbox.x0);
    const lineHeight = Math.max(6, line.bbox.y1 - line.bbox.y0);
    const colGapThreshold = Math.max(lineHeight * 1.6, 14);
    const bulletPrefixRe = /^(?:[-–—•*▪+]|\d+[.)]|[a-zA-Z][.)])$/;

    // Split wide horizontal gaps into separate phrases so multi-column text &
    // table cells do not merge into a single spanning box, while keeping a
    // leading bullet/list marker attached to its paragraph text.
    const segments: Array<{ text: string; x0: number; x1: number; y0: number; y1: number }> = [];
    for (const w of cleanWords) {
      const prev = segments[segments.length - 1];
      const gap = prev ? w.bbox.x0 - prev.x1 : Infinity;
      const isBulletPrefix =
        prev &&
        segments.length === 1 &&
        bulletPrefixRe.test(prev.text) &&
        gap <= lineHeight * 4;
      if (prev && (gap <= colGapThreshold || isBulletPrefix)) {
        prev.text = `${prev.text} ${w.text}`;
        prev.x1 = Math.max(prev.x1, w.bbox.x1);
        prev.y0 = Math.min(prev.y0, w.bbox.y0);
        prev.y1 = Math.max(prev.y1, w.bbox.y1);
      } else {
        segments.push({
          text: w.text,
          x0: w.bbox.x0,
          x1: w.bbox.x1,
          y0: w.bbox.y0,
          y1: w.bbox.y1,
        });
      }
    }

    for (const seg of segments) {
      const font = /[^\p{ASCII}]/u.test(seg.text) ? primaryFont : latinFont;
      const width = Math.max(4, seg.x1 - seg.x0);
      const height = Math.max(6, seg.y1 - seg.y0);
      try {
        const widthAtOne = font.widthOfTextAtSize(seg.text, 1);
        const fitted = widthAtOne > 0 ? width / widthAtOne : height * 0.85;
        const size = Math.max(
          MIN_TEXT_SIZE,
          Math.round(Math.min(fitted, height * 0.85) * 2) / 2
        );
        page.drawText(seg.text, {
          x: seg.x0,
          y: pageHeight - seg.y1 + height * DESCENT_RATIO,
          font,
          size,
          color: rgb(0, 0, 0),
        });
      } catch {
        droppedLines++;
      }
    }
  }
  return droppedLines;
}

const DEFAULT_PER_PAGE_TIMEOUT_MS = 5 * 60 * 1000;
const PDF_CLEANUP_INTERVAL_PAGES = 25;

function recognizeWithTimeout(
  worker: Tesseract.Worker,
  canvas: HTMLCanvasElement,
  timeoutMs: number
): Promise<Tesseract.RecognizeResult> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`OCR recognize timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    worker
      .recognize(canvas, {}, { text: true, hocr: true })
      .then((result) => {
        clearTimeout(timer);
        resolve(result);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

export async function performOcr(
  pdfBytes: Uint8Array | ArrayBuffer,
  options: OcrOptions
): Promise<OcrResult> {
  const {
    language,
    resolution,
    binarize,
    whitelist,
    embedFullFonts,
    psm,
    perPageTimeoutMs,
    textOnly,
    onProgress,
  } = options;
  const progress = onProgress || (() => {});
  const pageTimeoutMs = perPageTimeoutMs ?? DEFAULT_PER_PAGE_TIMEOUT_MS;
  const warnings: OcrWarning[] = [];

  const worker = await createConfiguredTesseractWorker(
    language,
    1,
    function (m: { status: string; progress: number }) {
      progress(m.status, m.progress || 0);
    }
  );

  let fullText = '';
  const pageTexts: string[] = [];
  let newPdfDoc: PDFDocument | undefined;

  try {
    await worker.setParameters({
      tessedit_pageseg_mode: psm ?? Tesseract.PSM.AUTO,
    });

    if (whitelist) {
      await worker.setParameters({
        tessedit_char_whitelist: whitelist,
      });
    }

    const sourcePdfDoc = await loadPdfDocument(pdfBytes);
    const pdfDataCopy =
      pdfBytes instanceof Uint8Array
        ? pdfBytes.slice()
        : new Uint8Array(pdfBytes.slice(0));
    const pdf = await getPDFDocument({ data: pdfDataCopy }).promise;
    newPdfDoc = await PDFDocument.create();

    newPdfDoc.registerFontkit(fontkit);

    progress('Loading fonts...', 0);

    const selectedLangs = language.split('+');
    const cjkLangs = ['jpn', 'chi_sim', 'chi_tra', 'kor'];
    const indicLangs = [
      'hin',
      'ben',
      'guj',
      'kan',
      'mal',
      'ori',
      'pan',
      'tam',
      'tel',
      'sin',
    ];
    const priorityLangs = [...cjkLangs, ...indicLangs, 'ara', 'rus', 'ukr'];

    const primaryLang =
      selectedLangs.find((l) => priorityLangs.includes(l)) ||
      selectedLangs[0] ||
      'eng';

    const hasCJK = selectedLangs.some((l) => cjkLangs.includes(l));
    const hasLatin =
      selectedLangs.some((l) => !priorityLangs.includes(l)) ||
      selectedLangs.includes('eng');
    const primaryFontFamily = languageToFontFamily[primaryLang] ?? 'Noto Sans';
    const latinFontFamily = languageToFontFamily['eng'] ?? 'Noto Sans';
    const sharesLatinFamily = primaryFontFamily === latinFontFamily;
    const needsSeparateLatinFont =
      priorityLangs.includes(primaryLang) &&
      hasLatin &&
      !hasCJK &&
      !sharesLatinFamily;

    let primaryFont: PDFFont;
    let latinFont: PDFFont;

    try {
      if (needsSeparateLatinFont) {
        const [scriptFontBytes, latinFontBytes] = await Promise.all([
          getFontForLanguage(primaryLang),
          getFontForLanguage('eng'),
        ]);
        primaryFont = await newPdfDoc.embedFont(scriptFontBytes, {
          subset: !embedFullFonts,
        });
        latinFont = await newPdfDoc.embedFont(latinFontBytes, {
          subset: !embedFullFonts,
        });
      } else {
        const fontBytes = await getFontForLanguage(primaryLang);
        primaryFont = await newPdfDoc.embedFont(fontBytes, {
          subset: !embedFullFonts,
        });
        latinFont = primaryFont;
      }
    } catch (e) {
      console.error('Font loading failed, falling back to Helvetica', e);
      primaryFont = await newPdfDoc.embedFont(StandardFonts.Helvetica);
      latinFont = primaryFont;
    }

    const targetPages =
      options.pageNumbers && options.pageNumbers.length > 0
        ? options.pageNumbers.filter((p) => p >= 1 && p <= pdf.numPages)
        : Array.from({ length: pdf.numPages }, (_, idx) => idx + 1);

    for (let idx = 0; idx < targetPages.length; idx++) {
      const i = targetPages[idx];
      progress(
        `Processing page ${idx + 1} of ${targetPages.length}`,
        idx / targetPages.length
      );

      const pdfJsPage = await pdf.getPage(i);
      try {
        const viewport = pdfJsPage.getViewport({ scale: resolution });

        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Failed to create canvas context');

        await pdfJsPage.render({ canvasContext: context, viewport, canvas })
          .promise;

        const baseSize = pdfJsPage.getViewport({ scale: 1 });
        const detectedGrid = textOnly
          ? detectScanGridBoundaries(
              context.getImageData(0, 0, canvas.width, canvas.height),
              baseSize.width,
              baseSize.height
            )
          : null;

        if (binarize) {
          binarizeCanvas(context);
        }

        let pageText = '';
        let pageHocr = '';
        try {
          const result = await recognizeWithTimeout(
            worker,
            canvas,
            pageTimeoutMs
          );
          pageText = result.data.text ?? '';
          pageHocr = result.data.hocr ?? '';
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          warnings.push({
            page: i,
            kind: /timed out/i.test(message)
              ? 'recognize-timeout'
              : 'recognize-error',
            message,
          });
        }

        canvas.width = 0;
        canvas.height = 0;

        if (textOnly) {
          // The rendered page, rotation included, is what was recognized.
          const textPage = newPdfDoc.addPage([baseSize.width, baseSize.height]);
          if (detectedGrid) {
            const { colsPts, rowsPts } = detectedGrid;
            const leftX = colsPts[0];
            const rightX = colsPts[colsPts.length - 1];
            const topY = baseSize.height - rowsPts[0];
            const bottomY = baseSize.height - rowsPts[rowsPts.length - 1];
            for (const yTop of rowsPts) {
              const y = baseSize.height - yTop;
              textPage.drawLine({
                start: { x: leftX, y },
                end: { x: rightX, y },
                thickness: 0.75,
                color: rgb(0, 0, 0),
              });
            }
            for (const x of colsPts) {
              textPage.drawLine({
                start: { x, y: topY },
                end: { x, y: bottomY },
                thickness: 0.75,
                color: rgb(0, 0, 0),
              });
            }
          }
          if (pageHocr) {
            const ocrPage = parseHocrDocument(pageHocr);
            scaleOcrPageToPdfPoints(ocrPage, baseSize.width, baseSize.height);
            const droppedLines = drawOcrTextLines(
              textPage,
              ocrPage,
              baseSize.height,
              primaryFont,
              latinFont
            );
            if (droppedLines > 0) {
              warnings.push({
                page: i,
                kind: 'draw-error',
                message: `${droppedLines} line(s) could not be written`,
              });
            }
          }
          fullText += pageText + '\n\n';
          pageTexts.push(pageText);
          continue;
        }

        const [copiedPage] = await newPdfDoc.copyPages(sourcePdfDoc, [i - 1]);
        newPdfDoc.addPage(copiedPage);

        if (pageHocr) {
          const ocrPage = parseHocrDocument(pageHocr);
          const pdfPageWidth = copiedPage.getWidth();
          const pdfPageHeight = copiedPage.getHeight();
          scaleOcrPageToPdfPoints(ocrPage, pdfPageWidth, pdfPageHeight);
          const drawStats = drawOcrTextLayer(
            copiedPage,
            ocrPage,
            pdfPageHeight,
            primaryFont,
            latinFont
          );
          if (drawStats.droppedWords > 0 || drawStats.droppedSpaces > 0) {
            warnings.push({
              page: i,
              kind: 'draw-error',
              message: `${drawStats.droppedWords} word(s) and ${drawStats.droppedSpaces} space(s) failed to render in the text layer`,
            });
          }
        }

        fullText += pageText + '\n\n';
        pageTexts.push(pageText);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        warnings.push({ page: i, kind: 'page-error', message });
      } finally {
        pdfJsPage.cleanup();
      }

      if (i % PDF_CLEANUP_INTERVAL_PAGES === 0) {
        pdf.cleanup();
      }
    }
  } finally {
    await worker.terminate();
  }

  if (!newPdfDoc) {
    throw new Error('OCR aborted before any page was processed');
  }

  const savedBytes = await newPdfDoc.save();

  return {
    pdfBytes: new Uint8Array(savedBytes),
    pdfDoc: newPdfDoc,
    fullText,
    pageTexts,
    warnings,
  };
}
