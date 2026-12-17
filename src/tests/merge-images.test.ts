import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  imageBytesToSinglePagePdf,
  isMergeImageFile,
  isMergeSupportedFile,
  normalizeMergeFiles,
} from '../js/logic/merge-images.js';

// Valid 1x1 transparent PNG
const TINY_PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  ),
  (c) => c.charCodeAt(0)
);

describe('merge-images helpers', () => {
  it('detects supported image and pdf files by mime or extension', () => {
    expect(isMergeImageFile({ name: 'scan.jpg', type: 'image/jpeg' })).toBe(true);
    expect(isMergeImageFile({ name: 'photo.PNG', type: '' })).toBe(true);
    expect(isMergeImageFile({ name: 'pic.webp', type: 'image/webp' })).toBe(true);
    expect(isMergeImageFile({ name: 'doc.pdf', type: 'application/pdf' })).toBe(false);

    expect(isMergeSupportedFile({ name: 'doc.pdf', type: '' })).toBe(true);
    expect(isMergeSupportedFile({ name: 'pic.jpeg', type: '' })).toBe(true);
    expect(isMergeSupportedFile({ name: 'notes.txt', type: 'text/plain' })).toBe(false);
  });

  it('converts a PNG byte buffer into a valid single-page PDF File', async () => {
    const file = await imageBytesToSinglePagePdf(
      TINY_PNG,
      'image/png',
      'signature.png'
    );
    expect(file.type).toBe('application/pdf');
    expect(file.name).toBe('signature.png.pdf');

    const pdf = await PDFDocument.load(new Uint8Array(await file.arrayBuffer()));
    expect(pdf.getPageCount()).toBe(1);
    const { width, height } = pdf.getPage(0).getSize();
    expect(width).toBeGreaterThan(100);
    expect(height).toBeGreaterThan(100);
  });

  it('normalizes mixed files, keeping PDFs, converting PNGs, skipping unsupported', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    const pdfBytes = await doc.save();

    const pdfFile = new File([new Uint8Array(pdfBytes)], 'first.pdf', {
      type: 'application/pdf',
    });
    const pngFile = new File([TINY_PNG], 'stamp.png', { type: 'image/png' });
    const txtFile = new File(['hello'], 'ignore.txt', { type: 'text/plain' });

    const out = await normalizeMergeFiles([pdfFile, pngFile, txtFile]);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(pdfFile);
    expect(out[1].name).toBe('stamp.png.pdf');
    expect(out[1].type).toBe('application/pdf');
  });
});
