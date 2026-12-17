/**
 * Rich text / opinion boxes ("Thêm ý kiến") for the Sign tool.
 *
 * Boxes are positioned as fractions of the displayed page and rendered into
 * the PDF as true vector text, background fills, borders, and underlines using
 * pdf-lib + fontkit so Vietnamese diacritics, alignment, and zoom match the
 * on-screen preview.
 */
import {
  PDFDocument,
  PDFFont,
  degrees,
  rgb,
  type RGB,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { displayToPdf } from './sign-images.js';

export type CommentAlign = 'left' | 'center' | 'right' | 'justify';
export type CommentFontFamily = 'sans' | 'serif' | 'mono';
export type CommentBorderStyle = 'none' | 'solid' | 'dashed';
export type CommentFontVariant = 'regular' | 'bold' | 'italic' | 'boldItalic';

export interface SignCommentStyle {
  fontFamily: CommentFontFamily;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: CommentAlign;
  color: string;
  lineHeight: number;
  letterSpacing: number;
  padding: number;
  bgColor: string;
  bgOpacity: number;
  borderStyle: CommentBorderStyle;
  borderWidth: number;
  borderColor: string;
}

export interface SignCommentPlacement extends SignCommentStyle {
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
}

export interface WrappedCommentLine {
  text: string;
  words: string[];
  isLastInParagraph: boolean;
}

export const DEFAULT_COMMENT_STYLE: SignCommentStyle = {
  fontFamily: 'serif',
  fontSize: 13,
  bold: false,
  italic: false,
  underline: false,
  align: 'left',
  color: '#1e3a8a',
  lineHeight: 1.35,
  letterSpacing: 0,
  padding: 6,
  bgColor: '#ffffff',
  bgOpacity: 0,
  borderStyle: 'none',
  borderWidth: 1.5,
  borderColor: '#1d4ed8',
};

export const COMMENT_PRESETS: Record<string, Partial<SignCommentStyle>> = {
  plain: {
    color: '#111827',
    bgOpacity: 0,
    borderStyle: 'none',
    padding: 4,
    bold: false,
  },
  blueBox: {
    color: '#1e3a8a',
    bgColor: '#eff6ff',
    bgOpacity: 0.92,
    borderStyle: 'solid',
    borderWidth: 1.5,
    borderColor: '#1d4ed8',
    padding: 8,
    bold: false,
  },
  redApproval: {
    color: '#b91c1c',
    bgColor: '#fef2f2',
    bgOpacity: 0.92,
    borderStyle: 'solid',
    borderWidth: 1.5,
    borderColor: '#dc2626',
    padding: 8,
    bold: true,
  },
};

export type FontLoader = (
  variant: CommentFontVariant,
  family: CommentFontFamily
) => Promise<Uint8Array>;

const LIBERATION_FILES: Record<CommentFontVariant, string> = {
  regular: 'LiberationSans-Regular.ttf',
  bold: 'LiberationSans-Bold.ttf',
  italic: 'LiberationSans-Italic.ttf',
  boldItalic: 'LiberationSans-BoldItalic.ttf',
};

const LOCAL_FONT_CANDIDATES: Record<
  CommentFontFamily,
  Partial<Record<CommentFontVariant, string[]>>
> = {
  sans: {},
  serif: {
    regular: ['TimesNewRomanPSMT', 'Times New Roman'],
    bold: ['TimesNewRomanPS-BoldMT', 'Times New Roman Bold'],
    italic: ['TimesNewRomanPS-ItalicMT', 'Times New Roman Italic'],
    boldItalic: ['TimesNewRomanPS-BoldItalicMT', 'Times New Roman Bold Italic'],
  },
  mono: {
    regular: ['CourierNewPSMT', 'Courier New'],
    bold: ['CourierNewPS-BoldMT', 'Courier New Bold'],
    italic: ['CourierNewPS-ItalicMT', 'Courier New Italic'],
    boldItalic: ['CourierNewPS-BoldItalicMT', 'Courier New Bold Italic'],
  },
};

const fontByteCache = new Map<string, Promise<Uint8Array>>();

interface LocalFontRecord {
  postscriptName?: string;
  fullName?: string;
  blob: () => Promise<Blob>;
}

async function tryLoadLocalFont(
  family: CommentFontFamily,
  variant: CommentFontVariant
): Promise<Uint8Array | null> {
  if (family === 'sans') return null;
  const queryLocalFonts = (
    globalThis as unknown as {
      queryLocalFonts?: () => Promise<LocalFontRecord[]>;
    }
  ).queryLocalFonts;
  if (typeof queryLocalFonts !== 'function') return null;
  const targets = LOCAL_FONT_CANDIDATES[family][variant];
  if (!targets || targets.length === 0) return null;
  try {
    const fonts = await queryLocalFonts();
    const normalized = new Set(targets.map((n) => n.toLowerCase()));
    const match = fonts.find(
      (f) =>
        (f.postscriptName && normalized.has(f.postscriptName.toLowerCase())) ||
        (f.fullName && normalized.has(f.fullName.toLowerCase()))
    );
    if (!match) return null;
    const blob = await match.blob();
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    return null;
  }
}

async function defaultLoadFontBytes(
  variant: CommentFontVariant,
  family: CommentFontFamily
): Promise<Uint8Array> {
  const key = `${family}:${variant}`;
  const cached = fontByteCache.get(key);
  if (cached) return cached;

  const promise = (async () => {
    const base =
      (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/';
    if (
      typeof window !== 'undefined' &&
      window.location?.protocol === 'app:'
    ) {
      const familyKey = family === 'serif' ? 'times' : family;
      try {
        const sysRes = await fetch(
          `${base}__system-fonts/${familyKey}-${variant}.ttf`
        );
        if (sysRes.ok) {
          return new Uint8Array(await sysRes.arrayBuffer());
        }
      } catch {
        // Fall through to browser local fonts or bundled fonts.
      }
    }
    const local = await tryLoadLocalFont(family, variant);
    if (local && local.length > 0) return local;
    const url = `${base}pdfjs-viewer/standard_fonts/${LIBERATION_FILES[variant]}`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Could not load font ${url}: HTTP ${res.status}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  })();

  fontByteCache.set(key, promise);
  return promise;
}

function parseHexColor(hex: string, fallback = '#111827'): RGB {
  const clean = /^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1] ??
    /^#?([0-9a-f]{6})$/i.exec(fallback)?.[1] ??
    '111827';
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return rgb(r, g, b);
}

function fontVariantOf(bold: boolean, italic: boolean): CommentFontVariant {
  if (bold && italic) return 'boldItalic';
  if (bold) return 'bold';
  if (italic) return 'italic';
  return 'regular';
}

/**
 * Splits text into wrapped lines inside `maxWidth`.
 * Preserves explicit line breaks (`\n`) and marks the last line of each
 * paragraph so `justify` alignment leaves paragraph endings left-aligned.
 */
export function wrapCommentLines(
  text: string,
  maxWidth: number,
  measureText: (sample: string) => number
): WrappedCommentLine[] {
  const safeMax = Math.max(8, maxWidth);
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n');
  const lines: WrappedCommentLine[] = [];

  for (const para of paragraphs) {
    const tokens = para.trim() === '' ? [] : para.trim().split(/\s+/);
    if (tokens.length === 0) {
      lines.push({ text: '', words: [], isLastInParagraph: true });
      continue;
    }

    let currentWords: string[] = [];
    const flush = (isLastInParagraph: boolean) => {
      if (currentWords.length === 0) return;
      lines.push({
        text: currentWords.join(' '),
        words: currentWords,
        isLastInParagraph,
      });
      currentWords = [];
    };

    for (const token of tokens) {
      if (currentWords.length > 0) {
        const candidate = `${currentWords.join(' ')} ${token}`;
        if (measureText(candidate) <= safeMax) {
          currentWords.push(token);
          continue;
        }
        flush(false);
      }

      if (measureText(token) <= safeMax) {
        currentWords.push(token);
        continue;
      }

      // Break a single oversized word character-by-character.
      let chunk = '';
      for (const ch of token) {
        if (chunk && measureText(chunk + ch) > safeMax) {
          lines.push({ text: chunk, words: [chunk], isLastInParagraph: false });
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      if (chunk) currentWords.push(chunk);
    }

    flush(true);
  }

  return lines;
}

function measureWithSpacing(
  font: PDFFont,
  sample: string,
  fontSize: number,
  letterSpacing: number
): number {
  if (!sample) return 0;
  const base = font.widthOfTextAtSize(sample, fontSize);
  if (letterSpacing === 0) return base;
  const chars = [...sample].length;
  return base + Math.max(0, chars - 1) * letterSpacing;
}

function drawRun(
  page: ReturnType<PDFDocument['getPage']>,
  text: string,
  uStart: number,
  vBaseline: number,
  rotation: number,
  pageWidth: number,
  pageHeight: number,
  font: PDFFont,
  fontSize: number,
  letterSpacing: number,
  color: RGB
): number {
  if (!text) return 0;
  if (letterSpacing === 0) {
    const pt = displayToPdf(uStart, vBaseline, rotation, pageWidth, pageHeight);
    page.drawText(text, {
      x: pt.x,
      y: pt.y,
      size: fontSize,
      font,
      color,
      rotate: degrees(rotation),
    });
    return font.widthOfTextAtSize(text, fontSize);
  }

  let cursor = uStart;
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const pt = displayToPdf(cursor, vBaseline, rotation, pageWidth, pageHeight);
    page.drawText(ch, {
      x: pt.x,
      y: pt.y,
      size: fontSize,
      font,
      color,
      rotate: degrees(rotation),
    });
    cursor += font.widthOfTextAtSize(ch, fontSize);
    if (i < chars.length - 1) cursor += letterSpacing;
  }
  return cursor - uStart;
}

/** Draws rich text / opinion boxes into the PDF as vector text and shapes. */
export async function drawSignComments(
  pdfBytes: Uint8Array,
  comments: SignCommentPlacement[],
  loadFontBytes: FontLoader = defaultLoadFontBytes
): Promise<Uint8Array> {
  const active = comments.filter(
    (c) =>
      c.text.trim().length > 0 ||
      c.bgOpacity > 0 ||
      c.borderStyle !== 'none'
  );
  if (active.length === 0) return pdfBytes;

  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  doc.registerFontkit(fontkit);

  const embeddedFonts = new Map<string, PDFFont>();
  const getFont = async (
    family: CommentFontFamily,
    variant: CommentFontVariant,
    sampleText: string
  ): Promise<PDFFont> => {
    const key = `${family}:${variant}`;
    let font = embeddedFonts.get(key);
    if (!font) {
      const bytes = await loadFontBytes(variant, family);
      font = await doc.embedFont(bytes, { subset: true });
      embeddedFonts.set(key, font);
    }
    try {
      if (sampleText) font.encodeText(sampleText);
      return font;
    } catch {
      const fallbackKey = `sans:${variant}`;
      let fallback = embeddedFonts.get(fallbackKey);
      if (!fallback) {
        const bytes = await loadFontBytes(variant, 'sans');
        fallback = await doc.embedFont(bytes, { subset: true });
        embeddedFonts.set(fallbackKey, fallback);
      }
      return fallback;
    }
  };

  for (const comment of active) {
    if (comment.pageIndex < 0 || comment.pageIndex >= doc.getPageCount()) {
      continue;
    }
    const page = doc.getPage(comment.pageIndex);
    const box = page.getCropBox();
    const rotation = page.getRotation().angle;
    const sideways = ((rotation % 180) + 180) % 180 === 90;
    const shownWidth = sideways ? box.height : box.width;
    const shownHeight = sideways ? box.width : box.height;

    const fontSize = Math.min(72, Math.max(8, comment.fontSize || 13));
    const lineHeight = Math.min(2.5, Math.max(1.0, comment.lineHeight || 1.35));
    const letterSpacing = Math.min(4, Math.max(0, comment.letterSpacing || 0));
    const pad = Math.min(24, Math.max(0, comment.padding ?? 6));
    const borderW =
      comment.borderStyle === 'none'
        ? 0
        : Math.min(6, Math.max(0.5, comment.borderWidth || 1.5));

    const u = comment.x * shownWidth;
    const v = comment.y * shownHeight;
    const boxW = Math.max(24, comment.width * shownWidth);
    const innerW = Math.max(12, boxW - pad * 2);

    const variant = fontVariantOf(comment.bold, comment.italic);
    const font = await getFont(comment.fontFamily, variant, comment.text);
    const measure = (s: string) =>
      measureWithSpacing(font, s, fontSize, letterSpacing);
    const wrapped = wrapCommentLines(comment.text, innerW, measure);

    const lineStep = fontSize * lineHeight;
    const minContentHeight = Math.max(lineStep, wrapped.length * lineStep) + pad * 2;
    const boxH = Math.max(comment.height * shownHeight, minContentHeight);

    const hasFill = comment.bgOpacity > 0;
    const hasBorder = comment.borderStyle !== 'none' && borderW > 0;
    if (hasFill || hasBorder) {
      const rectAnchor = displayToPdf(
        u,
        v + boxH,
        rotation,
        box.width,
        box.height
      );
      page.drawRectangle({
        x: box.x + rectAnchor.x,
        y: box.y + rectAnchor.y,
        width: boxW,
        height: boxH,
        rotate: degrees(rotation),
        ...(hasFill
          ? {
              color: parseHexColor(comment.bgColor, '#ffffff'),
              opacity: Math.min(1, Math.max(0, comment.bgOpacity)),
            }
          : {}),
        ...(hasBorder
          ? {
              borderColor: parseHexColor(comment.borderColor, '#1d4ed8'),
              borderWidth: borderW,
              ...(comment.borderStyle === 'dashed'
                ? { borderDashArray: [4, 3] }
                : {}),
            }
          : {}),
      });
    }

    const textColor = parseHexColor(comment.color, '#111827');
    const spaceW = measure(' ');

    for (let i = 0; i < wrapped.length; i++) {
      const line = wrapped[i];
      if (!line.text) continue;

      const vBaseline = v + pad + fontSize * 0.85 + i * lineStep;
      const lineW = measure(line.text);
      let uStart = u + pad;
      let renderedW: number;

      if (
        comment.align === 'justify' &&
        !line.isLastInParagraph &&
        line.words.length > 1
      ) {
        const wordsW = line.words.reduce((acc, w) => acc + measure(w), 0);
        const gap = Math.max(spaceW, (innerW - wordsW) / (line.words.length - 1));
        let cursor = uStart;
        for (let wIdx = 0; wIdx < line.words.length; wIdx++) {
          const word = line.words[wIdx];
          const wWidth = drawRun(
            page,
            word,
            cursor,
            vBaseline,
            rotation,
            box.width,
            box.height,
            font,
            fontSize,
            letterSpacing,
            textColor
          );
          cursor += wWidth + (wIdx < line.words.length - 1 ? gap : 0);
        }
        renderedW = cursor - uStart;
      } else {
        if (comment.align === 'center') {
          uStart += Math.max(0, (innerW - lineW) / 2);
        } else if (comment.align === 'right') {
          uStart += Math.max(0, innerW - lineW);
        }
        renderedW = drawRun(
          page,
          line.text,
          uStart,
          vBaseline,
          rotation,
          box.width,
          box.height,
          font,
          fontSize,
          letterSpacing,
          textColor
        );
      }

      if (comment.underline && line.text.trim()) {
        const underlineV = vBaseline + Math.max(1, fontSize * 0.12);
        const p1 = displayToPdf(
          uStart,
          underlineV,
          rotation,
          box.width,
          box.height
        );
        const p2 = displayToPdf(
          uStart + renderedW,
          underlineV,
          rotation,
          box.width,
          box.height
        );
        page.drawLine({
          start: { x: box.x + p1.x, y: box.y + p1.y },
          end: { x: box.x + p2.x, y: box.y + p2.y },
          thickness: Math.max(0.6, fontSize * 0.065),
          color: textColor,
        });
      }
    }
  }

  return doc.save();
}
