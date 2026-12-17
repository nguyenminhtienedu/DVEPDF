import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  deletePages,
  insertBlankPage,
  insertImagePages,
  insertPdfPages,
  reorderPages,
} from '../js/desktop/studio/page-ops.js';

// Valid 1x1 transparent PNG
const ONE_PX_PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  ),
  (c) => c.charCodeAt(0)
);

async function makePdf(pageCount: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([400 + i * 20, 600]);
  }
  return new Uint8Array(await doc.save());
}

describe('studio page-ops', () => {
  it('inserts PDF pages at arbitrary position', async () => {
    const base = await makePdf(2);
    const extra = await makePdf(3);
    const { bytes, insertedCount } = await insertPdfPages(base, extra, 1);

    expect(insertedCount).toBe(3);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(5);
  });

  it('inserts PNG images as PDF pages', async () => {
    const base = await makePdf(1);
    const { bytes, insertedCount } = await insertImagePages(
      base,
      [{ bytes: ONE_PX_PNG, mime: 'image/png' }],
      1
    );

    expect(insertedCount).toBe(1);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(2);
  });

  it('deletes, inserts blank page, and reorders pages', async () => {
    const base = await makePdf(3);
    const withBlank = await insertBlankPage(base, 1);
    let doc = await PDFDocument.load(withBlank);
    expect(doc.getPageCount()).toBe(4);

    const reordered = await reorderPages(withBlank, [3, 2, 1, 0]);
    doc = await PDFDocument.load(reordered);
    expect(doc.getPageCount()).toBe(4);

    const deleted = await deletePages(reordered, [0, 3]);
    doc = await PDFDocument.load(deleted);
    expect(doc.getPageCount()).toBe(2);
  });
});
