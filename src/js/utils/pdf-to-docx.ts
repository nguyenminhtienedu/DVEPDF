/**
 * PDF to Word, shared by the PDF to Word page and the viewer's Convert tab:
 * - Automatically detects whether each page is a digital Word/Office PDF,
 *   a broken-ToUnicode PDF (e.g. WPS Docs), a scanned/image page, or a mix.
 * - Repairs broken Vietnamese /ToUnicode CMaps directly via OS system font
 *   glyph outline matching (100% exact diacritics, preserving native Word
 *   formatting) and fixes MuPDF's Vietnamese word-spacing bug.
 * - Automatically falls back to Vietnamese OCR + table grid reconstruction
 *   only for scanned/image pages or fonts that cannot be repaired locally.
 * - Flattens signature/ink annotations on digital pages so pdf2docx keeps them.
 * - Post-processes the generated .docx XML to restore spaces, avoid exact-height
 *   clipping, normalize NFC, and replace private-use bullet glyphs.
 */
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import type { PyMuPDFInstance } from '@/types';
import { getPDFDocument, readFileAsArrayBuffer } from './helpers.js';
import { onPyMuPDFLog } from './pymupdf-loader.js';
import { performOcr } from './ocr.js';
import { resolveConfiguredTesseractAvailableLanguages } from './tesseract-language-availability.js';
import { flattenAnnotationsForPrint } from '../desktop/print-layout.js';
import {
  decodeMuPdfSpacePlaceholders,
  repairPdfVietnameseFonts,
} from './pdf-vietnamese-repair.js';

// Fewer non-whitespace characters than this on a page counts as "no text" (scanned).
const MIN_TEXT_CHARS = 20;
// ~230 DPI renders crisp Vietnamese diacritics (dot-below, hook, tilde).
const OCR_SCALE = 3.2;

export type ScanHandlingMode = 'auto' | 'ocr-all' | 'keep';
export type DetectedPdfKind = 'digital' | 'repaired-font' | 'scan' | 'mixed';

// Note: JS `\b` only treats ASCII `[a-zA-Z0-9_]` as word chars and breaks on
// Vietnamese letters like `đ/Đ/ê/ơ/ư`, so use Unicode letter boundaries.
const HORN_CHECKED_SYLLABLE_RE =
  /(?:^|[^\p{L}])([\p{L}]*[ăơưĂƠƯ][\p{L}]*(?:ch|[ptc]))(?=$|[^\p{L}])/giu;
const ANY_VIET_CHECKED_SYLLABLE_RE =
  /(?:^|[^\p{L}])([\p{L}]*[ăâêôơưĂÂÊÔƠƯ][\p{L}]*(?:ch|[ptc]))(?=$|[^\p{L}])/giu;
const TONED_VIET_VOWEL_RE =
  /[áàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ]/i;
const PUA_BULLET_RE = /[\uF02A\uF02D\uF076\uF0A7\uF0B7\uF0D8\uF0FC]/;
const VIETNAMESE_MARKER_RE = /[đĐăĂơƠưƯ]/;

/**
 * Detects PDFs whose embedded ToUnicode CMap dropped Vietnamese tone marks
 * (e.g. "HỢP ĐỒNG" -> "HƠP ĐÔNG", "Độc lập" -> "Đôc lâp"). In valid Vietnamese
 * orthography, a checked syllable containing ă/â/ê/ô/ơ/ư and ending in -p, -t,
 * -c, -ch MUST carry sắc or nặng somewhere in the syllable (so valid words like
 * "được", "nước", "trước" pass because they contain ớ/ợ, whereas broken words
 * like "đươc", "HƠP", "Đôc", "lâp", "THIÊT" have no tone mark at all).
 */
export function hasBrokenVietnameseEncoding(text: string): boolean {
  if (!text || text.length < MIN_TEXT_CHARS) return false;
  const normalized = text.normalize('NFC');

  const hornChecked = (normalized.match(HORN_CHECKED_SYLLABLE_RE) ?? []).filter(
    (w) => !TONED_VIET_VOWEL_RE.test(w)
  );
  if (hornChecked.length >= 2) return true;

  const allChecked = (
    normalized.match(ANY_VIET_CHECKED_SYLLABLE_RE) ?? []
  ).filter((w) => !TONED_VIET_VOWEL_RE.test(w));
  if (allChecked.length >= 3 && VIETNAMESE_MARKER_RE.test(normalized)) {
    return true;
  }

  if (
    PUA_BULLET_RE.test(normalized) &&
    VIETNAMESE_MARKER_RE.test(normalized) &&
    allChecked.length >= 1
  ) {
    return true;
  }

  return false;
}

export interface PdfPageAnalysis {
  totalPages: number;
  /** Pages needing OCR (either image-only scan pages or still-broken font pages). */
  scanPages: number[];
  /** Pure image / scan pages with fewer than MIN_TEXT_CHARS characters. */
  imageOnlyPages: number[];
  /** Digital pages whose Vietnamese encoding is still broken. */
  brokenFontPages: number[];
  /** Clean digital text pages. */
  textPages: number[];
}

/** Inspect every page to classify which pages need OCR vs. stay digital. */
export async function analyzePdfTextPages(
  data: ArrayBuffer,
  options: { decodePlaceholders?: boolean } = {}
): Promise<PdfPageAnalysis> {
  // Pass a copy because PDF.js transfers/detaches the ArrayBuffer to its worker.
  const pdf = await getPDFDocument({ data: data.slice(0) }).promise;
  try {
    const scanPages: number[] = [];
    const imageOnlyPages: number[] = [];
    const textPages: number[] = [];
    const brokenFontPages: number[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      try {
        const content = await page.getTextContent();
        const chunks: string[] = [];
        let chars = 0;
        for (const item of content.items) {
          if ('str' in item) {
            chunks.push(item.str);
            chars += item.str.replace(/\s/g, '').length;
          }
        }
        const rawPageText = chunks.join(' ');
        const pageText = options.decodePlaceholders
          ? decodeMuPdfSpacePlaceholders(rawPageText)
          : rawPageText;
        if (chars < MIN_TEXT_CHARS) {
          scanPages.push(i);
          imageOnlyPages.push(i);
        } else if (hasBrokenVietnameseEncoding(pageText)) {
          scanPages.push(i);
          brokenFontPages.push(i);
        } else {
          textPages.push(i);
        }
      } finally {
        page.cleanup();
      }
    }
    return {
      totalPages: pdf.numPages,
      scanPages,
      imageOnlyPages,
      textPages,
      brokenFontPages,
    };
  } finally {
    await pdf.destroy();
  }
}

export async function hasText(file: Blob): Promise<boolean> {
  const data = (await readFileAsArrayBuffer(file as File)) as ArrayBuffer;
  const info = await analyzePdfTextPages(data);
  return info.textPages.length > 0 && info.scanPages.length === 0;
}

// Prefer pure 'vie' when available because vie.traineddata already handles
// ASCII letters/digits and mixing 'eng' causes Tesseract to strip diacritics
// from uppercase Vietnamese headings (e.g. "SẢN XUẤT" -> "SAN XUAT").
function ocrLanguages(): string {
  const available = resolveConfiguredTesseractAvailableLanguages();
  if (!available || available.includes('vie')) return 'vie';
  return available[0] || 'eng';
}

async function flattenPdfAnnotationsIfAny(
  bytes: Uint8Array
): Promise<Uint8Array | null> {
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    let hasAnnots = false;
    for (const page of doc.getPages()) {
      const annots = page.node.Annots();
      if (annots && annots.asArray().length > 0) {
        hasAnnots = true;
        break;
      }
    }
    if (!hasAnnots) return null;
    flattenAnnotationsForPrint(doc);
    return new Uint8Array(await doc.save());
  } catch {
    return null;
  }
}

export interface PreparePdfForWordResult {
  file: File;
  recognized: boolean;
  ocrPagesCount: number;
  repairedFonts: number;
  remappedSpaces: boolean;
  detectedKind: DetectedPdfKind;
}

/**
 * Automatically detects PDF type (Word/digital PDF, broken-CMap PDF, scanned/image
 * PDF, or mixed) and prepares the cleanest possible input for pdf2docx:
 * 1. Repairs broken Vietnamese /ToUnicode CMaps via system font glyph matching
 *    and encodes reversible MuPDF space placeholders.
 * 2. Analyzes every page after CMap repair.
 * 3. Runs OCR only on pages that are still scanned/image-only or still have
 *    unrepairable broken Vietnamese encoding (unless mode === 'ocr-all' or 'keep').
 * 4. Flattens signature/ink annotations on digital pages so they appear in Word.
 */
export async function recognizeIfScanned(
  file: File,
  progress: {
    onScan?: (scanCount: number, totalPages: number) => void;
    onPage?: (at: number, total: number) => void;
    onDetect?: (kind: DetectedPdfKind, detail: string) => void;
    mode?: ScanHandlingMode;
  } = {}
): Promise<PreparePdfForWordResult> {
  const mode: ScanHandlingMode = progress.mode ?? 'auto';
  const rawBuffer = (await readFileAsArrayBuffer(file)) as ArrayBuffer;
  const rawBytes = new Uint8Array(rawBuffer);

  // Step 1: Repair broken /ToUnicode CMaps + apply MuPDF Vietnamese space fix
  const repaired = await repairPdfVietnameseFonts(rawBytes, {
    encodeMuPdfSpaces: true,
  });
  const workingBytes = repaired.bytes;
  const workingBuffer: ArrayBuffer = new Uint8Array(workingBytes).buffer;

  if (mode === 'keep') {
    const flattened = await flattenPdfAnnotationsIfAny(workingBytes);
    const outBytes = flattened ?? workingBytes;
    const detectedKind: DetectedPdfKind =
      repaired.repairedFonts > 0 ? 'repaired-font' : 'digital';
    return {
      file: new File([outBytes as BlobPart], file.name, {
        type: 'application/pdf',
      }),
      recognized: false,
      ocrPagesCount: 0,
      repairedFonts: repaired.repairedFonts,
      remappedSpaces: repaired.remappedSpaces,
      detectedKind,
    };
  }

  const analysis =
    mode === 'ocr-all'
      ? null
      : await analyzePdfTextPages(workingBuffer, {
          decodePlaceholders: repaired.remappedSpaces,
        });

  const pagesToOcr = mode === 'ocr-all' ? undefined : analysis!.scanPages;

  if (pagesToOcr && pagesToOcr.length === 0) {
    const flattened = await flattenPdfAnnotationsIfAny(workingBytes);
    const outBytes = flattened ?? workingBytes;
    const detectedKind: DetectedPdfKind =
      repaired.repairedFonts > 0 ? 'repaired-font' : 'digital';
    progress.onDetect?.(
      detectedKind,
      repaired.repairedFonts > 0
        ? `Phát hiện PDF từ Word bị lỗi bảng mã font: đã khôi phục dấu tiếng Việt (${repaired.repairedGlyphs} ký tự)`
        : 'Phát hiện PDF văn bản gốc (từ Word/Office): chuyển trực tiếp giữ nguyên bố cục'
    );
    return {
      file: new File([outBytes as BlobPart], file.name, {
        type: 'application/pdf',
      }),
      recognized: false,
      ocrPagesCount: 0,
      repairedFonts: repaired.repairedFonts,
      remappedSpaces: repaired.remappedSpaces,
      detectedKind,
    };
  }

  const totalPages = analysis?.totalPages ?? 1;
  const scanCount = pagesToOcr ? pagesToOcr.length : totalPages;
  const isAllScan = !pagesToOcr || pagesToOcr.length === totalPages;
  const detectedKind: DetectedPdfKind = isAllScan ? 'scan' : 'mixed';
  progress.onDetect?.(
    detectedKind,
    isAllScan
      ? `Phát hiện tệp PDF scan/ảnh (${scanCount} trang): tự động nhận dạng chữ (OCR)...`
      : `Phát hiện tệp hỗn hợp (${totalPages - scanCount} trang văn bản, ${scanCount} trang scan/ảnh): đang xử lý tự động...`
  );
  progress.onScan?.(scanCount, totalPages);

  const result = await performOcr(rawBytes.slice(), {
    language: ocrLanguages(),
    resolution: OCR_SCALE,
    binarize: false,
    whitelist: '',
    textOnly: true,
    pageNumbers: pagesToOcr,
    onProgress: (status) => {
      const page = /^Processing page (\d+) of (\d+)/.exec(status);
      if (page) progress.onPage?.(Number(page[1]), Number(page[2]));
    },
  });

  if (isAllScan) {
    return {
      file: new File([result.pdfBytes as BlobPart], file.name, {
        type: 'application/pdf',
      }),
      recognized: true,
      ocrPagesCount: pagesToOcr
        ? pagesToOcr.length
        : result.pdfDoc.getPageCount(),
      repairedFonts: repaired.repairedFonts,
      remappedSpaces: false,
      detectedKind,
    };
  }

  // Merge repaired digital pages (with flattened annotations) + OCR'd scan pages
  const digitalDoc = await PDFDocument.load(workingBytes, {
    ignoreEncryption: true,
  });
  flattenAnnotationsForPrint(digitalDoc);
  const ocrDoc = await PDFDocument.load(result.pdfBytes);
  const merged = await PDFDocument.create();

  const scanPosByPage = new Map<number, number>();
  pagesToOcr!.forEach((pageNum, idx) => scanPosByPage.set(pageNum, idx));

  for (let p = 1; p <= analysis!.totalPages; p++) {
    const ocrIdx = scanPosByPage.get(p);
    if (ocrIdx !== undefined && ocrIdx < ocrDoc.getPageCount()) {
      const [copied] = await merged.copyPages(ocrDoc, [ocrIdx]);
      merged.addPage(copied);
    } else {
      const [copied] = await merged.copyPages(digitalDoc, [p - 1]);
      merged.addPage(copied);
    }
  }

  const mergedBytes = new Uint8Array(await merged.save());
  return {
    file: new File([mergedBytes as BlobPart], file.name, {
      type: 'application/pdf',
    }),
    recognized: true,
    ocrPagesCount: pagesToOcr!.length,
    repairedFonts: repaired.repairedFonts,
    remappedSpaces: repaired.remappedSpaces,
    detectedKind,
  };
}

const PUA_MAP: Record<string, string> = {
  '\uF02A': '*',
  '\uF02D': '–',
  '\uF076': '✓',
  '\uF0A7': '▪',
  '\uF0B7': '•',
  '\uF0D8': '➢',
  '\uF0FC': '✓',
};

const ENDS_WITH_NON_ASCII_LATIN_RE = /[\u00C0-\u024F\u1E00-\u1EFF]$/;
const STARTS_WITH_LETTER_RE = /^\p{L}/u;

/**
 * Post-processes word/document.xml produced by pdf2docx:
 * 1. Restores MuPDF Vietnamese space placeholders (when enabled), replaces
 *    private-use bullet glyphs, and normalizes Unicode combining marks to NFC.
 * 2. Restores line-wrap spaces dropped by pdf2docx's CJK heuristic when a
 *    wrapped line ends in a Vietnamese accented letter (e.g. "thiết bị" +
 *    "ghế gỗ dựa" or "THÀNH PHỐ HỒ" + "CHÍ MINH").
 * 3. Unlocks exact row/line heights to `atLeast` so Word never slices tall
 *    Vietnamese diacritics or clips wrapped table cells, while tightening pure
 *    empty vertical spacer paragraphs slightly to prevent blank overflow pages.
 */
export function sanitizeDocumentXml(
  xml: string,
  options: { decodeSpacePlaceholders?: boolean } = {}
): string {
  // 1. Allow table rows to grow if cell content wraps
  let out = xml.replace(/w:hRule="exact"/g, 'w:hRule="atLeast"');

  // 2. Unlock text paragraph exact line height -> atLeast; tighten pure empty spacers
  out = out.replace(/<w:p\b[\s\S]*?<\/w:p>/g, (para) => {
    const hasTextOrDrawing = para.includes('<w:t') || para.includes('<w:drawing');
    if (hasTextOrDrawing) {
      return para.replace(/w:lineRule="exact"/g, 'w:lineRule="atLeast"');
    }
    return para.replace(
      /(<w:spacing\b[^>]*\bw:line=")(\d+)("[^>]*\bw:lineRule="exact")/g,
      (_m, prefix: string, val: string, suffix: string) =>
        `${prefix}${Math.max(20, Math.round(Number(val) * 0.88))}${suffix}`
    );
  });

  // 3. Decode space placeholders (if used), replace PUA bullets, normalize NFC inside <w:t>
  out = out.replace(
    /(<w:t\b[^>]*>)([\s\S]*?)(<\/w:t>)/g,
    (_m, open: string, text: string, close: string) => {
      let fixed = options.decodeSpacePlaceholders
        ? decodeMuPdfSpacePlaceholders(text)
        : text;
      fixed = fixed
        .replace(/[\uF02A\uF02D\uF076\uF0A7\uF0B7\uF0D8\uF0FC]/g, (ch) => PUA_MAP[ch] ?? ch)
        .normalize('NFC');
      return `${open}${fixed}${close}`;
    }
  );

  // 4. Fix pdf2docx's CJK line-wrap missing-space bug: two consecutive <w:r>
  //    runs with identical <w:rPr> where run 1 is a line (contains whitespace)
  //    ending in a non-ASCII Latin/Vietnamese letter without trailing space and
  //    run 2 starts with a letter.
  out = out.replace(
    /(<w:r>(<w:rPr>[\s\S]*?<\/w:rPr>)<w:t(?:\s[^>]*)?>)([^<]*)(<\/w:t><\/w:r>)(?=<w:r>\2<w:t(?:\s[^>]*)?>([^<]+)<\/w:t><\/w:r>)/g,
    (
      match,
      openRun: string,
      _rPr: string,
      t1: string,
      closeRun: string,
      t2: string
    ) => {
      if (
        /\s/.test(t1) &&
        ENDS_WITH_NON_ASCII_LATIN_RE.test(t1) &&
        STARTS_WITH_LETTER_RE.test(t2)
      ) {
        const preservedOpen = openRun.includes('xml:space="preserve"')
          ? openRun
          : openRun.replace(/<w:t(\s|>)/, '<w:t xml:space="preserve"$1');
        return `${preservedOpen}${t1} ${closeRun}`;
      }
      return match;
    }
  );

  return out;
}

export async function sanitizeDocxBlob(
  blob: Blob,
  options: { decodeSpacePlaceholders?: boolean } = {}
): Promise<Blob> {
  try {
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const docEntry = zip.file('word/document.xml');
    if (!docEntry) return blob;
    const xml = await docEntry.async('string');
    const sanitized = sanitizeDocumentXml(xml, options);
    if (sanitized === xml) return blob;
    zip.file('word/document.xml', sanitized);
    return await zip.generateAsync({
      type: 'blob',
      mimeType: DOCX_TYPE,
      compression: 'DEFLATE',
    });
  } catch (err) {
    console.warn('[pdfToDocx] Could not post-process DOCX XML:', err);
    return blob;
  }
}

/**
 * Makes the .docx, following the page pdf2docx is on: it reads every page
 * ("[3/4] Parsing pages"), then writes every page ("[4/4] Creating pages").
 * Falls back to repairing malformed xref/stream tables via PyMuPDF once on failure.
 */
export async function convertToDocx(
  pymupdf: PyMuPDFInstance,
  file: File,
  onPage?: (writing: boolean, at: number, total: number) => void,
  options: { decodeSpacePlaceholders?: boolean } = {}
): Promise<Blob> {
  let writing = false;
  const stop = onPyMuPDFLog((text) => {
    if (text.includes('[4/4]')) writing = true;
    const page = /\((\d+)\/(\d+)\) Page/.exec(text);
    if (page) onPage?.(writing, Number(page[1]), Number(page[2]));
  });
  try {
    let rawBlob: Blob;
    try {
      rawBlob = await pymupdf.pdfToDocx(file);
    } catch (firstErr) {
      if (typeof pymupdf.repairPdf === 'function') {
        try {
          writing = false;
          const repairedBlob = await pymupdf.repairPdf(file);
          const repairedFile = new File([repairedBlob], file.name, {
            type: 'application/pdf',
          });
          rawBlob = await pymupdf.pdfToDocx(repairedFile);
        } catch {
          throw firstErr;
        }
      } else {
        throw firstErr;
      }
    }
    return await sanitizeDocxBlob(rawBlob, options);
  } finally {
    stop();
  }
}

export const DOCX_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
