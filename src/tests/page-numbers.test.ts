import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  addPageNumbers,
  computePageNumberLabel,
  computePageNumberPosition,
  resolvePageNumberRange,
} from '../js/utils/pdf-operations.js';

describe('page numbering options & helpers', () => {
  it('resolves default range across all pages', () => {
    expect(resolvePageNumberRange(5, {})).toEqual({
      startPage: 1,
      endPage: 5,
      startNumber: 1,
      displayTotal: 5,
    });
  });

  it('skips cover pages and starts numbering from custom startNumber', () => {
    const opts = {
      format: 'page_x_of_y' as const,
      startPage: 3,
      endPage: 5,
      startNumber: 1,
    };
    expect(computePageNumberLabel(0, 6, opts)).toBeNull();
    expect(computePageNumberLabel(1, 6, opts)).toBeNull();
    expect(computePageNumberLabel(2, 6, opts)).toBe('1 / 3');
    expect(computePageNumberLabel(3, 6, opts)).toBe('2 / 3');
    expect(computePageNumberLabel(4, 6, opts)).toBe('3 / 3');
    expect(computePageNumberLabel(5, 6, opts)).toBeNull();
  });

  it('supports continuing numbering from a higher number (e.g. startNumber = 10)', () => {
    const opts = {
      format: 'simple' as const,
      startPage: 2,
      endPage: 4,
      startNumber: 10,
    };
    expect(computePageNumberLabel(0, 4, opts)).toBeNull();
    expect(computePageNumberLabel(1, 4, opts)).toBe('10');
    expect(computePageNumberLabel(2, 4, opts)).toBe('11');
    expect(computePageNumberLabel(3, 4, opts)).toBe('12');
  });

  it('writes page numbers only to selected physical pages in addPageNumbers', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    doc.addPage([595, 842]);
    doc.addPage([595, 842]);
    const input = new Uint8Array(await doc.save());

    const out = await addPageNumbers(input, {
      position: 'bottom-center',
      fontSize: 12,
      format: 'simple',
      color: { r: 0, g: 0, b: 0 },
      startPage: 2,
      endPage: 3,
      startNumber: 5,
    });

    const outDoc = await PDFDocument.load(out);
    expect(outDoc.getPageCount()).toBe(3);
    // Page 1 untouched (no content stream added)
    expect(outDoc.getPage(0).node.Contents()).toBeUndefined();
    // Pages 2 and 3 received text content streams
    expect(outDoc.getPage(1).node.Contents()).toBeDefined();
    expect(outDoc.getPage(2).node.Contents()).toBeDefined();
  });

  it('computes custom coordinates and preset offsets accurately', () => {
    const centered = computePageNumberPosition(600, 800, 0, 0, 20, 12, 'custom', {
      customX: 0.5,
      customY: 0.25,
    });
    expect(centered.x).toBe(290);
    // y from bottom: 800 * (1 - 0.25) - 6 = 594
    expect(centered.y).toBe(594);

    // Clamps out-of-range custom coordinates safely inside page bounds
    const clamped = computePageNumberPosition(600, 800, 0, 0, 20, 12, 'custom', {
      customX: 1.5,
      customY: -0.5,
    });
    expect(clamped.x).toBe(577);
    expect(clamped.y).toBe(785);

    const baseBottom = computePageNumberPosition(
      600,
      800,
      0,
      0,
      20,
      12,
      'bottom-center'
    );
    const shifted = computePageNumberPosition(
      600,
      800,
      0,
      0,
      20,
      12,
      'bottom-center',
      { offsetXPt: 30, offsetYPt: 15 }
    );
    expect(shifted.x).toBe(baseBottom.x + 30);
    expect(shifted.y).toBe(baseBottom.y + 15);
  });

  it('writes custom-positioned page numbers in addPageNumbers', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    const out = await addPageNumbers(new Uint8Array(await doc.save()), {
      position: 'custom',
      fontSize: 12,
      format: 'simple',
      color: { r: 0, g: 0, b: 0 },
      customX: 0.85,
      customY: 0.1,
    });
    const outDoc = await PDFDocument.load(out);
    expect(outDoc.getPage(0).node.Contents()).toBeDefined();
  });
});
