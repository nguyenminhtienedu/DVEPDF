import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  extractBorderlessTablesFromWords,
  normalizeTableRows,
  makeUniqueSheetName,
  buildExcelBlob,
  buildCsvBlob,
  tableRowsToCsv,
  type WordBox,
  type ExtractedTable,
} from '../js/utils/pdf-tables';

describe('pdf-tables extraction & export helpers', () => {
  it('reconstructs borderless & horizontal-only Vietnamese tables without splitting words', () => {
    // Simulate a borderless 3-column table with multi-word Vietnamese phrases
    const words: WordBox[] = [
      // Row 1 (header)
      { x0: 50, y0: 100, x1: 72, y1: 112, text: 'STT' },
      { x0: 120, y0: 100, x1: 145, y1: 112, text: 'Nội' },
      { x0: 148, y0: 100, x1: 175, y1: 112, text: 'dung' },
      { x0: 320, y0: 100, x1: 355, y1: 112, text: 'Thành' },
      { x0: 358, y0: 100, x1: 385, y1: 112, text: 'tiền' },
      // Row 2
      { x0: 55, y0: 124, x1: 65, y1: 136, text: '1' },
      { x0: 120, y0: 124, x1: 145, y1: 136, text: 'Ván' },
      { x0: 148, y0: 124, x1: 170, y1: 136, text: 'sàn' },
      { x0: 173, y0: 124, x1: 205, y1: 136, text: 'nhựa' },
      { x0: 320, y0: 124, x1: 390, y1: 136, text: '19,170,000' },
      // Row 3
      { x0: 55, y0: 148, x1: 65, y1: 160, text: '2' },
      { x0: 120, y0: 148, x1: 145, y1: 160, text: 'Nẹp' },
      { x0: 148, y0: 148, x1: 180, y1: 160, text: 'nhựa' },
      { x0: 332, y0: 148, x1: 390, y1: 160, text: '840,000' },
    ];

    const tables = extractBorderlessTablesFromWords(words);
    expect(tables).toHaveLength(1);
    expect(tables[0]).toEqual([
      ['STT', 'Nội dung', 'Thành tiền'],
      ['1', 'Ván sàn nhựa', '19,170,000'],
      ['2', 'Nẹp nhựa', '840,000'],
    ]);
  });

  it('normalizes whitespace and strips completely empty rows/columns', () => {
    const normalized = normalizeTableRows([
      [null, '', null],
      ['  STT ', '', '  Ghi chú\r\nchi tiết  '],
      ['1', null, '  Đạt  '],
      ['', '', ''],
    ]);
    expect(normalized).toEqual([
      ['STT', 'Ghi chú\nchi tiết'],
      ['1', 'Đạt'],
    ]);
  });

  it('creates unique Excel worksheet names within 31 chars', () => {
    const used = new Set<string>();
    const a = makeUniqueSheetName('Bảng rất dài [2026]/chi tiết*', used);
    const b = makeUniqueSheetName('Bảng rất dài [2026]/chi tiết*', used);
    expect(a.length).toBeLessThanOrEqual(31);
    expect(b.length).toBeLessThanOrEqual(31);
    expect(a).not.toBe(b);
    expect(a).not.toMatch(/[\\/?*[\]:]/);
  });

  it('builds valid XLSX workbooks and UTF-8 BOM CSV output', async () => {
    const sampleTables: ExtractedTable[] = [
      {
        page: 1,
        rows: [
          ['STT', 'Mục'],
          ['1', 'Tiếng Việt, có dấu "đầy đủ"'],
        ],
        rowCount: 2,
        colCount: 2,
        markdown: '| STT | Mục |\n| --- | --- |\n| 1 | Tiếng Việt |',
        source: 'lines',
      },
      {
        page: 2,
        rows: [
          ['A', 'B'],
          ['3', '4'],
        ],
        rowCount: 2,
        colCount: 2,
        markdown: '| A | B |\n| --- | --- |\n| 3 | 4 |',
        source: 'text',
      },
    ];

    const xlsxBlob = buildExcelBlob(sampleTables, 'per-table');
    const wb = XLSX.read(await xlsxBlob.arrayBuffer(), { type: 'array' });
    expect(wb.SheetNames).toEqual(['Bang 1 (T1)', 'Bang 2 (T2)']);

    const csvBlob = buildCsvBlob(sampleTables);
    const csvBytes = new Uint8Array(await csvBlob.arrayBuffer());
    expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
      csvBytes
    );
    expect(csvText.startsWith('\uFEFF')).toBe(true);
    expect(csvText).toContain('"Tiếng Việt, có dấu ""đầy đủ"""');
    expect(tableRowsToCsv([['a', 'b']])).toBe('a,b');
  });
});
