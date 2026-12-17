import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PDFDocument, degrees } from 'pdf-lib';
import {
  DEFAULT_COMMENT_STYLE,
  drawSignComments,
  wrapCommentLines,
  type CommentFontFamily,
  type CommentFontVariant,
} from '../js/logic/sign-comments';

const FONT_MAP: Record<CommentFontVariant, string> = {
  regular: 'LiberationSans-Regular.ttf',
  bold: 'LiberationSans-Bold.ttf',
  italic: 'LiberationSans-Italic.ttf',
  boldItalic: 'LiberationSans-BoldItalic.ttf',
};

const loadLocalTestFont = async (
  variant: CommentFontVariant,
  _family: CommentFontFamily
): Promise<Uint8Array> => {
  const file = path.resolve(
    process.cwd(),
    'public/pdfjs-viewer/standard_fonts',
    FONT_MAP[variant]
  );
  return new Uint8Array(fs.readFileSync(file));
};

describe('sign-comments', () => {
  it('defaults comment font family to Times New Roman (serif)', () => {
    expect(DEFAULT_COMMENT_STYLE.fontFamily).toBe('serif');
  });

  it('wraps multi-paragraph text and marks paragraph endings', () => {
    const measure = (s: string) => s.length * 6;
    const lines = wrapCommentLines(
      'Dong y phe duyet ho so nay.\nKy ten xac nhan.',
      70,
      measure
    );

    expect(lines.length).toBeGreaterThan(2);
    const firstParaEnd = lines.findIndex((l) => l.text.includes('nay.'));
    expect(firstParaEnd).toBeGreaterThanOrEqual(0);
    expect(lines[firstParaEnd].isLastInParagraph).toBe(true);
    expect(lines[0].isLastInParagraph).toBe(false);
    expect(lines[lines.length - 1].isLastInParagraph).toBe(true);
  });

  it('draws Vietnamese comments with alignment, styling, background, and border', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    const baseBytes = await doc.save();

    const result = await drawSignComments(
      baseBytes,
      [
        {
          ...DEFAULT_COMMENT_STYLE,
          pageIndex: 0,
          x: 0.1,
          y: 0.15,
          width: 0.45,
          height: 0.12,
          text: 'Đồng ý phê duyệt hồ sơ.\nNgười ký: Nguyễn Minh Tiến',
          align: 'justify',
          bold: true,
          italic: true,
          underline: true,
          letterSpacing: 0.5,
          bgColor: '#eff6ff',
          bgOpacity: 0.9,
          borderStyle: 'dashed',
          borderWidth: 1.5,
          borderColor: '#1d4ed8',
        },
        {
          ...DEFAULT_COMMENT_STYLE,
          pageIndex: 0,
          x: 0.2,
          y: 0.5,
          width: 0.3,
          height: 0.05,
          text: 'Căn giữa & Căn phải',
          align: 'center',
        },
      ],
      loadLocalTestFont
    );

    expect(result.length).toBeGreaterThan(baseBytes.length);
    const reloaded = await PDFDocument.load(result);
    expect(reloaded.getPageCount()).toBe(1);
  });

  it('handles rotated pages without throwing', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    page.setRotation(degrees(90));
    const baseBytes = await doc.save();

    const result = await drawSignComments(
      baseBytes,
      [
        {
          ...DEFAULT_COMMENT_STYLE,
          pageIndex: 0,
          x: 0.15,
          y: 0.2,
          width: 0.35,
          height: 0.08,
          text: 'Xác nhận trang xoay 90 độ',
          align: 'right',
          bgOpacity: 0.85,
          borderStyle: 'solid',
        },
      ],
      loadLocalTestFont
    );

    expect(result.length).toBeGreaterThan(baseBytes.length);
  });

  it('skips empty transparent boxes and returns original bytes', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    const baseBytes = await doc.save();

    const result = await drawSignComments(
      baseBytes,
      [
        {
          ...DEFAULT_COMMENT_STYLE,
          pageIndex: 0,
          x: 0.1,
          y: 0.1,
          width: 0.3,
          height: 0.05,
          text: '   ',
          bgOpacity: 0,
          borderStyle: 'none',
        },
      ],
      loadLocalTestFont
    );

    expect(result).toBe(baseBytes);
  });

  it('embeds Windows Times New Roman with Vietnamese diacritics when available', async () => {
    const winTimes = path.join(
      process.env.WINDIR || 'C:\\Windows',
      'Fonts',
      'times.ttf'
    );
    if (!fs.existsSync(winTimes)) return;

    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    const baseBytes = await doc.save();

    const result = await drawSignComments(
      baseBytes,
      [
        {
          ...DEFAULT_COMMENT_STYLE,
          pageIndex: 0,
          x: 0.1,
          y: 0.2,
          width: 0.5,
          height: 0.1,
          text: 'Đồng ý phê duyệt — Nguyễn Minh Tiến',
        },
      ],
      async () => new Uint8Array(fs.readFileSync(winTimes))
    );

    expect(result.length).toBeGreaterThan(baseBytes.length);
  });
});
