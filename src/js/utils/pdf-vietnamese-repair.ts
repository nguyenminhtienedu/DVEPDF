/**
 * Pure-JS Vietnamese PDF font & MuPDF spacing repair:
 *
 * 1. Corrupted /ToUnicode CMap repair:
 *    WPS Docs and several Word-to-PDF exporters embed intact subsetted TrueType
 *    glyph outlines (/FontFile2) while writing a broken /ToUnicode CMap that
 *    strips Vietnamese tone marks (e.g. "HỢP ĐỒNG" -> "HƠP ĐÔNG"). By matching
 *    each embedded glyph's vector outline path against the matching OS system
 *    font served via `/__system-fonts/<key>`, we restore 100% exact Unicode
 *    codepoints directly in the PDF before PyMuPDF/pdf2docx parses it.
 *
 * 2. MuPDF Vietnamese word-spacing fix:
 *    MuPDF's stext engine fails to insert inter-word spaces after characters in
 *    the Latin Extended Additional block (U+1EA0..U+1EF9: ế, ộ, ứ, ỗ, ố, ồ, …)
 *    when a PDF positions words via TJ kerning instead of explicit space glyphs
 *    (producing "ghếgỗdựa", "THÀNH PHỐHỒCHÍ MINH"). Remapping U+1EA0..U+1EF9
 *    to unused Latin Extended-B placeholders (U+0180..U+024F, excluding
 *    Ơ/ơ/Ư/ư) before PyMuPDF reads the PDF and decoding back afterward restores
 *    spaces cleanly across PDF -> Word, Excel, CSV, and Text.
 */
import fontkit from '@pdf-lib/fontkit';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFStream,
  decodePDFRawStream,
} from 'pdf-lib';

// 90 Vietnamese precomposed characters in Latin Extended Additional (U+1EA0..U+1EF9)
const VIET_EXT_START = 0x1ea0;
const VIET_EXT_END = 0x1ef9;
// Existing Vietnamese characters inside Latin Extended-B that must NOT be used as placeholders
const RESERVED_LATIN_B = new Set([0x01a0, 0x01a1, 0x01af, 0x01b0]);

const TO_PLACEHOLDER = new Map<number, number>();
const FROM_PLACEHOLDER = new Map<string, string>();
const PLACEHOLDER_CODEPOINTS = new Set<number>();

{
  const placeholders: number[] = [];
  for (
    let cp = 0x0180;
    cp <= 0x024f && placeholders.length < VIET_EXT_END - VIET_EXT_START + 1;
    cp++
  ) {
    if (!RESERVED_LATIN_B.has(cp)) placeholders.push(cp);
  }
  for (let cp = VIET_EXT_START; cp <= VIET_EXT_END; cp++) {
    const ph = placeholders[cp - VIET_EXT_START];
    TO_PLACEHOLDER.set(cp, ph);
    PLACEHOLDER_CODEPOINTS.add(ph);
    FROM_PLACEHOLDER.set(String.fromCodePoint(ph), String.fromCodePoint(cp));
  }
}

export function encodeMuPdfSpacePlaceholder(cp: number): number | undefined {
  return TO_PLACEHOLDER.get(cp);
}

/** Restore U+0180..U+024F MuPDF-space placeholders back to U+1EA0..U+1EF9 and normalize NFC. */
export function decodeMuPdfSpacePlaceholders(text: string): string {
  if (!text) return text;
  return text
    .replace(/[\u0180-\u024F]/g, (ch) => FROM_PLACEHOLDER.get(ch) ?? ch)
    .normalize('NFC');
}

interface FontkitPathCommand {
  command: string;
  args: number[];
}

interface FontkitGlyph {
  id: number;
  path?: { commands?: FontkitPathCommand[] };
}

interface FontkitFace {
  numGlyphs: number;
  characterSet: number[];
  postscriptName?: string;
  getGlyph(gid: number): FontkitGlyph | null;
  glyphForCodePoint(cp: number): FontkitGlyph | null;
}

interface FontkitCollection {
  fonts: FontkitFace[];
}

function openFontFace(bytes: Uint8Array, preferRegular = true): FontkitFace | null {
  try {
    const created = (
      fontkit as unknown as {
        create(buf: Uint8Array): FontkitFace | FontkitCollection;
      }
    ).create(bytes);
    if ('fonts' in created && Array.isArray(created.fonts)) {
      if (preferRegular) {
        const reg = created.fonts.find(
          (f) => !/Bold|Italic|Oblique/i.test(f.postscriptName || '')
        );
        return reg ?? created.fonts[0] ?? null;
      }
      return created.fonts[0] ?? null;
    }
    return created as FontkitFace;
  } catch {
    return null;
  }
}

function glyphSignature(face: FontkitFace, gid: number): string | null {
  try {
    const glyph = face.getGlyph(gid);
    if (!glyph) return null;
    const cmds = glyph.path?.commands;
    if (!cmds || cmds.length === 0) return null;
    let sig = '';
    for (let i = 0; i < cmds.length; i++) {
      const c = cmds[i];
      sig += c.command;
      for (let j = 0; j < c.args.length; j++) {
        sig += Math.round(c.args[j]) + ',';
      }
    }
    return sig;
  } catch {
    return null;
  }
}

function buildSigMap(face: FontkitFace): Map<string, number> {
  const map = new Map<string, number>();
  const cps = face.characterSet.filter(
    (cp) =>
      (cp >= 0x0020 && cp <= 0x024f) ||
      (cp >= 0x1e00 && cp <= 0x1eff) ||
      (cp >= 0x2000 && cp <= 0x206f) ||
      (cp >= 0x2200 && cp <= 0x22ff)
  );
  // Prioritize standard ASCII, Vietnamese Đ/đ (over Icelandic Eth Ð), and standard dashes
  const priority = (cp: number): number => {
    if (cp >= 0x0020 && cp <= 0x007e) return 0;
    if (cp === 0x0110 || cp === 0x0111) return 0;
    if (cp === 0x00d0 || cp === 0x00a0 || cp === 0x00ad) return 6;
    if (cp === 0x2013 || cp === 0x2014) return 1;
    if (cp >= 0x00c0 && cp <= 0x024f) return 2;
    if (cp >= 0x1e00 && cp <= 0x1eff) return 2;
    return 3;
  };
  cps.sort((a, b) => priority(a) - priority(b) || a - b);

  for (const cp of cps) {
    const g = face.glyphForCodePoint(cp);
    if (!g || g.id === 0) continue;
    const sig = glyphSignature(face, g.id);
    if (sig && !map.has(sig)) map.set(sig, cp);
  }
  return map;
}

type FontStyle = 'regular' | 'bold' | 'italic' | 'boldItalic';

function detectStyle(name: string): FontStyle {
  const isBold = /Bold|Demi|Heavy|Black|Semibold|BD\b/i.test(name);
  const isItalic = /Italic|Oblique|Slant/i.test(name);
  if (isBold && isItalic) return 'boldItalic';
  if (isBold) return 'bold';
  if (isItalic) return 'italic';
  return 'regular';
}

/** Map a PDF BaseFont name (e.g. `/ESHXQI+TimesNewRomanPS-BoldMT`) to an allowlisted system font key. */
export function resolveSystemFontKey(baseFontName: string): string | null {
  const clean = baseFontName.replace(/^\//, '').replace(/^[A-Z]{6}\+/, '');
  const style = detectStyle(clean);

  if (/TimesNewRoman|Times[- ]?Roman|LiberationSerif/i.test(clean)) {
    return `times-${style}.ttf`;
  }
  if (/Arial|LiberationSans/i.test(clean)) {
    return `sans-${style}.ttf`;
  }
  if (/CourierNew|Courier[- ]?New|LiberationMono/i.test(clean)) {
    return `mono-${style}.ttf`;
  }
  if (/Calibri/i.test(clean)) {
    return `calibri-${style}.ttf`;
  }
  if (/Cambria/i.test(clean)) {
    return style === 'regular' ? 'cambria-regular.ttc' : `cambria-${style}.ttf`;
  }
  if (/Tahoma/i.test(clean)) {
    return style === 'bold' || style === 'boldItalic'
      ? 'tahoma-bold.ttf'
      : 'tahoma-regular.ttf';
  }
  if (/Verdana/i.test(clean)) {
    return `verdana-${style}.ttf`;
  }
  if (/Georgia/i.test(clean)) {
    return `georgia-${style}.ttf`;
  }
  if (/SegoeUI|Segoe[- ]?UI/i.test(clean)) {
    return `segoeui-${style}.ttf`;
  }
  if (/Consolas/i.test(clean)) {
    return `consola-${style}.ttf`;
  }
  return null;
}

const sigMapCache = new Map<string, Promise<Map<string, number> | null>>();

async function defaultFetchSystemFont(
  fontKey: string
): Promise<Uint8Array | null> {
  if (typeof fetch !== 'function') return null;
  try {
    const res = await fetch(`/__system-fonts/${fontKey}`);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    return buf.byteLength > 0 ? new Uint8Array(buf) : null;
  } catch {
    return null;
  }
}

async function getSystemSigMap(
  fontKey: string,
  fetchFont?: (fontKey: string) => Promise<Uint8Array | null>
): Promise<Map<string, number> | null> {
  if (!fetchFont) {
    let cached = sigMapCache.get(fontKey);
    if (!cached) {
      cached = (async () => {
        const bytes = await defaultFetchSystemFont(fontKey);
        if (!bytes) return null;
        const face = openFontFace(bytes, fontKey.includes('-regular.'));
        return face ? buildSigMap(face) : null;
      })();
      sigMapCache.set(fontKey, cached);
    }
    return cached;
  }
  const bytes = await fetchFont(fontKey);
  if (!bytes) return null;
  const face = openFontFace(bytes, fontKey.includes('-regular.'));
  return face ? buildSigMap(face) : null;
}

function incrementHexCodePoint(hex: string, delta: number): string {
  // Handle single BMP codepoint (4 hex digits) cleanly
  if (hex.length === 4) {
    return (parseInt(hex, 16) + delta)
      .toString(16)
      .toUpperCase()
      .padStart(4, '0');
  }
  // Multi-codepoint UTF-16BE string: increment last 16-bit unit per PDF spec 9.10.3
  const prefix = hex.slice(0, -4);
  const last = parseInt(hex.slice(-4), 16) + delta;
  return prefix + last.toString(16).toUpperCase().padStart(4, '0');
}

/** Parse both `beginbfchar` and `beginbfrange` sections of a PDF /ToUnicode CMap. */
export function parseToUnicodeCmap(cmapText: string): Map<number, string> {
  const entries = new Map<number, string>();

  // 1. Parse beginbfchar ... endbfchar
  for (const block of cmapText.matchAll(
    /beginbfchar([\s\S]*?)endbfchar/g
  )) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const cid = parseInt(m[1], 16);
      entries.set(cid, m[2].toUpperCase());
    }
  }

  // 2. Parse beginbfrange ... endbfrange
  for (const block of cmapText.matchAll(
    /beginbfrange([\s\S]*?)endbfrange/g
  )) {
    const body = block[1];
    // Form A: <start> <end> [<u1> <u2> ...]
    for (const m of body.matchAll(
      /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*?)\]/g
    )) {
      const start = parseInt(m[1], 16);
      const end = parseInt(m[2], 16);
      const dsts = [...m[3].matchAll(/<([0-9A-Fa-f]+)>/g)].map((x) =>
        x[1].toUpperCase()
      );
      for (let i = 0; i < dsts.length && start + i <= end; i++) {
        entries.set(start + i, dsts[i]);
      }
    }
    // Form B: <start> <end> <dstStart>
    for (const m of body.matchAll(
      /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g
    )) {
      const start = parseInt(m[1], 16);
      const end = parseInt(m[2], 16);
      const dstStart = m[3].toUpperCase();
      // Guard against runaway huge ranges (e.g. malformed 0000..FFFF)
      if (end - start > 4096) continue;
      for (let cid = start; cid <= end; cid++) {
        entries.set(cid, incrementHexCodePoint(dstStart, cid - start));
      }
    }
  }

  return entries;
}

export function buildToUnicodeCmap(entries: Map<number, string>): string {
  const sorted = [...entries.entries()].sort((a, b) => a[0] - b[0]);
  const lines = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo <</Registry (Adobe) /Ordering (UCS) /Supplement 0>> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
  ];
  for (let i = 0; i < sorted.length; i += 100) {
    const chunk = sorted.slice(i, i + 100);
    lines.push(`${chunk.length} beginbfchar`);
    for (const [cid, hex] of chunk) {
      lines.push(
        `<${cid.toString(16).toUpperCase().padStart(4, '0')}> <${hex}>`
      );
    }
    lines.push('endbfchar');
  }
  lines.push('endcmap CMapName currentdict /CMap defineresource pop end end');
  return lines.join('\n');
}

function decodeStreamBytes(stream: PDFStream): Uint8Array | null {
  try {
    if (stream instanceof PDFRawStream) {
      return decodePDFRawStream(stream).decode();
    }
    return stream.getContents();
  } catch {
    return null;
  }
}

export interface RepairVietnameseFontsOptions {
  /** Remap U+1EA0..U+1EF9 -> unused U+0180..U+024F so MuPDF preserves word spaces. */
  encodeMuPdfSpaces?: boolean;
  /** Optional font loader override (primarily for unit tests). */
  fetchFont?: (fontKey: string) => Promise<Uint8Array | null>;
}

export interface RepairVietnameseFontsResult {
  bytes: Uint8Array;
  repairedFonts: number;
  repairedGlyphs: number;
  remappedSpaces: boolean;
}

interface FontWorkItem {
  dict: PDFDict;
  entries: Map<number, string>;
  cmapChanged: boolean;
}

/**
 * Inspects embedded Type0/CIDFontType2 TrueType fonts in a PDF:
 * 1. Repairs broken /ToUnicode mappings by matching glyph vector outlines
 *    against the corresponding OS system font.
 * 2. Optionally applies a collision-checked reversible placeholder remap for
 *    U+1EA0..U+1EF9 so MuPDF inserts proper word spaces in Vietnamese text.
 */
export async function repairPdfVietnameseFonts(
  pdfBytes: Uint8Array,
  options: RepairVietnameseFontsOptions = {}
): Promise<RepairVietnameseFontsResult> {
  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  } catch {
    return {
      bytes: pdfBytes,
      repairedFonts: 0,
      repairedGlyphs: 0,
      remappedSpaces: false,
    };
  }

  const workItems: FontWorkItem[] = [];
  let repairedFonts = 0;
  let repairedGlyphs = 0;
  let hasPlaceholderCollision = false;

  for (const [, obj] of pdfDoc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    if (
      obj.get(PDFName.of('Type'))?.toString() !== '/Font' ||
      obj.get(PDFName.of('Subtype'))?.toString() !== '/Type0'
    ) {
      continue;
    }

    const toUniRef = obj.get(PDFName.of('ToUnicode'));
    const toUniObj = toUniRef ? pdfDoc.context.lookup(toUniRef) : null;
    const toUniBytes =
      toUniObj instanceof PDFStream ? decodeStreamBytes(toUniObj) : null;
    const existing = toUniBytes
      ? parseToUnicodeCmap(new TextDecoder('latin1').decode(toUniBytes))
      : new Map<number, string>();

    let cmapChanged = false;
    const baseFont = obj.get(PDFName.of('BaseFont'))?.toString() || '';
    const fontKey = resolveSystemFontKey(baseFont);

    if (fontKey) {
      const descArr = obj.lookup(PDFName.of('DescendantFonts'));
      const cidFont = descArr instanceof PDFArray ? descArr.lookup(0) : null;
      const fontDesc =
        cidFont instanceof PDFDict
          ? cidFont.lookup(PDFName.of('FontDescriptor'))
          : null;
      const fontFile =
        fontDesc instanceof PDFDict
          ? fontDesc.lookup(PDFName.of('FontFile2'))
          : null;

      if (cidFont instanceof PDFDict && fontFile instanceof PDFStream) {
        const sigMap = await getSystemSigMap(fontKey, options.fetchFont);
        const subBytes = sigMap ? decodeStreamBytes(fontFile) : null;
        const subFace = subBytes ? openFontFace(subBytes, false) : null;

        if (sigMap && subFace) {
          // Determine CID -> GID mapping (Identity by default, or explicit stream)
          const cidToGidObj = cidFont.lookup(PDFName.of('CIDToGIDMap'));
          const cidToGidBytes =
            cidToGidObj instanceof PDFStream
              ? decodeStreamBytes(cidToGidObj)
              : null;

          let fontRepairedCount = 0;
          if (cidToGidBytes && cidToGidBytes.length >= 2) {
            const totalCids = Math.floor(cidToGidBytes.length / 2);
            for (let cid = 1; cid < totalCids; cid++) {
              const gid =
                (cidToGidBytes[cid * 2] << 8) | cidToGidBytes[cid * 2 + 1];
              if (gid === 0 || gid >= subFace.numGlyphs) continue;
              const sig = glyphSignature(subFace, gid);
              if (!sig) continue;
              const uni = sigMap.get(sig);
              if (uni !== undefined) {
                const hex = uni.toString(16).toUpperCase().padStart(4, '0');
                if (existing.get(cid) !== hex) {
                  existing.set(cid, hex);
                  fontRepairedCount++;
                }
              }
            }
          } else {
            for (let gid = 1; gid < subFace.numGlyphs; gid++) {
              const sig = glyphSignature(subFace, gid);
              if (!sig) continue;
              const uni = sigMap.get(sig);
              if (uni !== undefined) {
                const hex = uni.toString(16).toUpperCase().padStart(4, '0');
                if (existing.get(gid) !== hex) {
                  existing.set(gid, hex);
                  fontRepairedCount++;
                }
              }
            }
          }

          if (fontRepairedCount > 0) {
            repairedFonts++;
            repairedGlyphs += fontRepairedCount;
            cmapChanged = true;
          }
        }
      }
    }

    // Check if any existing codepoint collides with our Latin Extended-B placeholder range
    if (options.encodeMuPdfSpaces && !hasPlaceholderCollision) {
      for (const hex of existing.values()) {
        for (let i = 0; i + 4 <= hex.length; i += 4) {
          const cp = parseInt(hex.slice(i, i + 4), 16);
          if (PLACEHOLDER_CODEPOINTS.has(cp)) {
            hasPlaceholderCollision = true;
            break;
          }
        }
        if (hasPlaceholderCollision) break;
      }
    }

    if (existing.size > 0) {
      workItems.push({ dict: obj, entries: existing, cmapChanged });
    }
  }

  let remappedSpaces = false;
  if (options.encodeMuPdfSpaces && !hasPlaceholderCollision) {
    for (const item of workItems) {
      for (const [cid, hex] of item.entries.entries()) {
        if (hex.length === 4) {
          const cp = parseInt(hex, 16);
          const ph = TO_PLACEHOLDER.get(cp);
          if (ph !== undefined) {
            item.entries.set(cid, ph.toString(16).toUpperCase().padStart(4, '0'));
            item.cmapChanged = true;
            remappedSpaces = true;
          }
        }
      }
    }
  }

  let anyWritten = false;
  for (const item of workItems) {
    if (!item.cmapChanged) continue;
    const cmap = buildToUnicodeCmap(item.entries);
    item.dict.set(
      PDFName.of('ToUnicode'),
      pdfDoc.context.register(pdfDoc.context.flateStream(cmap))
    );
    anyWritten = true;
  }

  if (!anyWritten) {
    return {
      bytes: pdfBytes,
      repairedFonts: 0,
      repairedGlyphs: 0,
      remappedSpaces: false,
    };
  }

  return {
    bytes: new Uint8Array(await pdfDoc.save()),
    repairedFonts,
    repairedGlyphs,
    remappedSpaces,
  };
}
