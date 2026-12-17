import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  buildPrintPdf,
  computeBookletSpreads,
  computeNupGrid,
  computeScalePlacement,
  selectPrintPages,
} from '../js/desktop/print-layout.js';

async function makeTestPdf(count: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < count; i++) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(`Page ${i + 1}`, { x: 40, y: 780, size: 14 });
  }
  return await doc.save();
}

describe('print-layout helpers', () => {
  it('selects pages across range modes, odd/even subsets, and reverse order', () => {
    expect(
      selectPrintPages({
        total: 6,
        mode: 'all',
        currentPage: 2,
        customRange: '',
        subset: 'odd',
        reverse: false,
      })
    ).toEqual([1, 3, 5]);

    expect(
      selectPrintPages({
        total: 6,
        mode: 'custom',
        currentPage: 1,
        customRange: '1-5',
        subset: 'even',
        reverse: true,
      })
    ).toEqual([4, 2]);

    expect(
      selectPrintPages({
        total: 6,
        mode: 'custom',
        currentPage: 1,
        customRange: 'bad-range',
        subset: 'all',
        reverse: false,
      })
    ).toBeNull();
  });

  it('computes N-up grids in horizontal and vertical orders', () => {
    const horiz = computeNupGrid([1, 2, 3, 4, 5], 4, 'horizontal', false);
    expect(horiz.cols).toBe(2);
    expect(horiz.rows).toBe(2);
    expect(horiz.sheets).toBe(2);
    expect(horiz.assignments[0]).toEqual([1, 2, 3, 4]);
    expect(horiz.assignments[1]).toEqual([5, null, null, null]);

    const vert = computeNupGrid([1, 2, 3, 4], 4, 'vertical', false);
    // Col-by-col: idx 0 -> row0 col0 (1), idx 1 -> row1 col0 (2), idx 2 -> row0 col1 (3), idx 3 -> row1 col1 (4)
    expect(vert.assignments[0]).toEqual([1, 3, 2, 4]);
  });

  it('computes booklet saddle-stitch spreads for 4 and 5 pages', () => {
    const s4 = computeBookletSpreads([1, 2, 3, 4], 'both');
    expect(s4).toEqual([
      { sheetIndex: 0, side: 'front', leftPage: 4, rightPage: 1 },
      { sheetIndex: 0, side: 'back', leftPage: 2, rightPage: 3 },
    ]);

    const s5FrontOnly = computeBookletSpreads([1, 2, 3, 4, 5], 'front');
    expect(s5FrontOnly).toEqual([
      { sheetIndex: 0, side: 'front', leftPage: null, rightPage: 1 },
      { sheetIndex: 1, side: 'front', leftPage: null, rightPage: 3 },
    ]);
  });

  it('computes centered vs top-left custom scale placement cleanly', () => {
    const centered = computeScalePlacement({
      docWidth: 500,
      docHeight: 700,
      sheetWidth: 600,
      sheetHeight: 800,
      scaleMode: 'custom',
      customScalePct: 50,
      autoRotate: true,
      autoCenter: true,
    });
    expect(centered.drawnWidth).toBe(250);
    expect(centered.offsetX).toBe(175);

    const topLeft = computeScalePlacement({
      docWidth: 500,
      docHeight: 700,
      sheetWidth: 600,
      sheetHeight: 800,
      scaleMode: 'custom',
      customScalePct: 50,
      autoRotate: false,
      autoCenter: false,
      marginPt: 20,
    });
    expect(topLeft.offsetX).toBe(20);
    expect(topLeft.offsetTopY).toBe(20);
    expect(topLeft.offsetBottomY).toBe(800 - 20 - 350);
  });

  it('builds valid vector PDFs for 4-up multiple, booklet, and scale modes', async () => {
    const sourceBytes = await makeTestPdf(5);

    const nupBytes = await buildPrintPdf(sourceBytes, {
      pages: [1, 2, 3, 4, 5],
      paperSize: 'A4',
      choosePaperByPdf: false,
      orientation: 'portrait',
      handling: 'multiple',
      scaleMode: 'fit',
      customScalePct: 100,
      autoRotate: true,
      autoCenter: true,
      pagesPerSheet: 4,
      pageOrder: 'horizontal',
      printPageBorder: true,
      bookletSubset: 'both',
      printWhat: 'documentAndAnnots',
    });
    expect(nupBytes).not.toBeNull();
    const nupDoc = await PDFDocument.load(nupBytes!);
    expect(nupDoc.getPageCount()).toBe(2);

    const bookletBytes = await buildPrintPdf(sourceBytes, {
      pages: [1, 2, 3, 4],
      paperSize: 'A4',
      choosePaperByPdf: false,
      orientation: 'auto',
      handling: 'booklet',
      scaleMode: 'fit',
      customScalePct: 100,
      autoRotate: true,
      autoCenter: true,
      pagesPerSheet: 4,
      pageOrder: 'horizontal',
      printPageBorder: false,
      bookletSubset: 'both',
      printWhat: 'documentOnly',
    });
    expect(bookletBytes).not.toBeNull();
    const bookletDoc = await PDFDocument.load(bookletBytes!);
    expect(bookletDoc.getPageCount()).toBe(2);
    const { width, height } = bookletDoc.getPage(0).getSize();
    expect(width).toBeGreaterThan(height);
  });
});
