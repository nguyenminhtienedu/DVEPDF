import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import {
  hasBrokenVietnameseEncoding,
  sanitizeDocumentXml,
  sanitizeDocxBlob,
} from '../js/utils/pdf-to-docx';
import {
  buildToUnicodeCmap,
  decodeMuPdfSpacePlaceholders,
  encodeMuPdfSpacePlaceholder,
  parseToUnicodeCmap,
  resolveSystemFontKey,
} from '../js/utils/pdf-vietnamese-repair';

describe('pdf-to-docx broken Vietnamese & XML sanitization', () => {
  it('detects broken WPS Docs Vietnamese ToUnicode text without false positives', () => {
    const wpsText =
      'CỘNG HOA XA HỘI CHU NGHIA VIÊT NAM\nĐôc lâp – Tư do – Hanh phuc\nHƠP ĐÔNG KINH TÊ\nCăn cư bô luât dân sư';
    expect(hasBrokenVietnameseEncoding(wpsText)).toBe(true);

    const wpsUppercaseAppendix =
      'PHỤ LỤC DANH MỤC THIÊT BI KÈM THEO HƠP ĐÔNG KINH TÊ ĐẠI VIÊT THÔNG SỐ KỸ THUẬT ĐVT';
    expect(hasBrokenVietnameseEncoding(wpsUppercaseAppendix)).toBe(true);

    const validVietnamese =
      'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM\nĐộc lập – Tự do – Hạnh phúc\nHỢP ĐỒNG KINH TẾ\nCăn cứ Bộ luật Dân sự của nước CHXHCN Việt Nam, hàng hóa được bảo hành trước ngày nghiệm thu đúng kích thước cam kết.';
    expect(hasBrokenVietnameseEncoding(validVietnamese)).toBe(false);

    // Valid NFD combining dot-below ("CÔ\u0323NG") must NOT falsely trigger OCR
    const validNfdVietnamese =
      'CÔ\u0323NG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM\nĐộc lập – Tự do – Hạnh phúc\nHỢP ĐỒNG KINH TẾ';
    expect(hasBrokenVietnameseEncoding(validNfdVietnamese)).toBe(false);

    const english =
      'This contract is entered into on December 22, 2026 between Company A and Company B for office furniture.';
    expect(hasBrokenVietnameseEncoding(english)).toBe(false);
  });

  it('unlocks exact line/row heights, normalizes NFC, fixes PUA bullets, decodes placeholders, and fixes CJK line-wrap missing spaces', async () => {
    const phE = String.fromCodePoint(
      encodeMuPdfSpacePlaceholder('ế'.codePointAt(0)!)!
    );
    const phI = String.fromCodePoint(
      encodeMuPdfSpacePlaceholder('ị'.codePointAt(0)!)!
    );

    const rawXml =
      `<w:document><w:body>` +
      `<w:p><w:pPr><w:spacing w:line="400" w:lineRule="exact"/></w:pPr><w:r><w:t>\uF02D CÔ\u0323NG HÒA</w:t></w:r></w:p>` +
      `<w:p><w:pPr><w:spacing w:line="500" w:lineRule="exact"/></w:pPr></w:p>` +
      `<w:p><w:r><w:rPr><w:sz w:val="28"/></w:rPr><w:t>mua bán thi${phE}t b${phI}</w:t></w:r><w:r><w:rPr><w:sz w:val="28"/></w:rPr><w:t>gh${phE} gỗ dựa</w:t></w:r></w:p>` +
      `<w:tbl><w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="600"/></w:trPr><w:tc><w:p><w:r><w:t>\uF0B7 Mục 1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
      `</w:body></w:document>`;

    const sanitized = sanitizeDocumentXml(rawXml, {
      decodeSpacePlaceholders: true,
    });
    expect(sanitized).toContain('w:lineRule="atLeast"');
    expect(sanitized).toContain('w:hRule="atLeast"');
    expect(sanitized).toContain('w:line="440" w:lineRule="exact"');
    expect(sanitized).toContain('– CỘNG HÒA');
    expect(sanitized).toContain('• Mục 1');
    expect(sanitized).toContain(
      '<w:t xml:space="preserve">mua bán thiết bị </w:t></w:r><w:r><w:rPr><w:sz w:val="28"/></w:rPr><w:t>ghế gỗ dựa</w:t>'
    );

    const zip = new JSZip();
    zip.file('word/document.xml', rawXml);
    const inBlob = await zip.generateAsync({ type: 'blob' });
    const outBlob = await sanitizeDocxBlob(inBlob, {
      decodeSpacePlaceholders: true,
    });
    const outZip = await JSZip.loadAsync(await outBlob.arrayBuffer());
    const outXml = await outZip.file('word/document.xml')!.async('string');
    expect(outXml).toContain('– CỘNG HÒA');
    expect(outXml).toContain('mua bán thiết bị ');
  });

  it('round-trips Vietnamese placeholders, system font keys, and ToUnicode CMaps', () => {
    // Every character in U+1EA0..U+1EF9 round-trips without colliding with Ơ/ơ/Ư/ư
    const reserved = new Set([0x01a0, 0x01a1, 0x01af, 0x01b0]);
    for (let cp = 0x1ea0; cp <= 0x1ef9; cp++) {
      const ph = encodeMuPdfSpacePlaceholder(cp);
      expect(ph).toBeDefined();
      expect(reserved.has(ph!)).toBe(false);
      expect(decodeMuPdfSpacePlaceholders(String.fromCodePoint(ph!))).toBe(
        String.fromCodePoint(cp)
      );
    }
    // Ơ/ơ/Ư/ư must remain untouched
    expect(decodeMuPdfSpacePlaceholders('ƠơƯư')).toBe('ƠơƯư');

    // Font key resolution
    expect(resolveSystemFontKey('/ESHXQI+TimesNewRomanPS-BoldMT')).toBe(
      'times-bold.ttf'
    );
    expect(resolveSystemFontKey('/ABCDEF+TimesNewRomanPS-BoldItalicMT')).toBe(
      'times-boldItalic.ttf'
    );
    expect(resolveSystemFontKey('/XYZABC+Calibri-Italic')).toBe(
      'calibri-italic.ttf'
    );
    expect(resolveSystemFontKey('/XYZABC+Cambria')).toBe('cambria-regular.ttc');
    expect(resolveSystemFontKey('/UnknownCustomFont')).toBeNull();

    // Parse both beginbfchar and beginbfrange
    const sampleCmap = `
      2 beginbfchar
      <0003> <0020>
      <0010> <1EC6>
      endbfchar
      2 beginbfrange
      <0020> <0022> <0041>
      <0030> <0031> [<0110> <0111>]
      endbfrange
    `;
    const parsed = parseToUnicodeCmap(sampleCmap);
    expect(parsed.get(0x0003)).toBe('0020');
    expect(parsed.get(0x0010)).toBe('1EC6');
    expect(parsed.get(0x0020)).toBe('0041');
    expect(parsed.get(0x0022)).toBe('0043');
    expect(parsed.get(0x0030)).toBe('0110');
    expect(parsed.get(0x0031)).toBe('0111');

    const rebuilt = buildToUnicodeCmap(parsed);
    const reparsed = parseToUnicodeCmap(rebuilt);
    expect(reparsed).toEqual(parsed);
  });
});
