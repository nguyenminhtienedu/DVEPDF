import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import {
  buildPrintPdf,
  computeBookletSpreads,
  computeNupGrid,
  computeScalePlacement,
  flattenAnnotationsForPrint,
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

  it('flattens iPad Ink annotations with AP+Matrix and InkList fallback before embedPage', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595.28, 841.89]);

    // Case 1: Ink annotation WITH /AP/N and a PDFKit-style /Matrix offset, lacking Print flag (/F 0)
    const appStream = doc.context.flateStream(
      '0 0 1 RG 2 w 110 210 m 190 290 l S',
      {
        Type: PDFName.of('XObject'),
        Subtype: PDFName.of('Form'),
        FormType: doc.context.obj(1),
        BBox: doc.context.obj([100, 200, 220, 320]),
        Matrix: doc.context.obj([1, 0, 0, 1, -100, -200]),
      }
    );
    const appRef = doc.context.register(appStream);
    const inkWithAp = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Ink',
      Rect: [100, 200, 220, 320],
      F: 0,
      AP: { N: appRef },
    });
    const inkWithApRef = doc.context.register(inkWithAp);

    // Case 2: Ink annotation WITHOUT /AP, using /InkList + /C + /BS
    const inkListOnly = doc.context.obj({
      Type: 'Annot',
      Subtype: 'Ink',
      Rect: [50, 50, 160, 120],
      C: [0.1, 0.2, 0.8],
      BS: { W: 3 },
      InkList: [[55, 60, 100, 90, 150, 110]],
    });
    const inkListRef = doc.context.register(inkListOnly);

    page.node.set(
      PDFName.of('Annots'),
      doc.context.obj([inkWithApRef, inkListRef])
    );

    const bytes = new Uint8Array(await doc.save());

    // Direct check: flattenAnnotationsForPrint creates XObject for AP annot & strokes for InkList
    const srcCopy = await PDFDocument.load(bytes);
    flattenAnnotationsForPrint(srcCopy);
    const flatPage = srcCopy.getPage(0);
    expect(flatPage.node.Annots()).toBeUndefined();
    const xObjects = flatPage.node.Resources()?.lookup(PDFName.of('XObject'));
    expect(xObjects).toBeInstanceOf(PDFDict);
    expect(flatPage.node.Contents()).toBeDefined();

    // End-to-end buildPrintPdf preserves embedded page + flattened ink in documentAndAnnots mode
    const outWithAnnots = await buildPrintPdf(bytes, {
      pages: [1],
      paperSize: 'A4',
      choosePaperByPdf: false,
      orientation: 'portrait',
      handling: 'scale',
      scaleMode: 'fit',
      customScalePct: 100,
      autoRotate: true,
      autoCenter: true,
      pagesPerSheet: 4,
      pageOrder: 'horizontal',
      printPageBorder: false,
      bookletSubset: 'both',
      printWhat: 'documentAndAnnots',
    });
    expect(outWithAnnots).not.toBeNull();
    const printedDoc = await PDFDocument.load(outWithAnnots!);
    expect(printedDoc.getPageCount()).toBe(1);
    const printedXObjects = printedDoc
      .getPage(0)
      .node.Resources()
      ?.lookup(PDFName.of('XObject'));
    expect(printedXObjects).toBeInstanceOf(PDFDict);
  });
});
