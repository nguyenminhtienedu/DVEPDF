/**
 * What the page grid does to a document: each takes the current bytes and
 * returns new ones, one history step. Pages are zero-based positions.
 */
import { degrees } from 'pdf-lib';
import { loadPdfDocument } from '../../utils/load-pdf-document.js';

async function edit(
  bytes: Uint8Array,
  change: (doc: Awaited<ReturnType<typeof loadPdfDocument>>) => void
): Promise<Uint8Array> {
  const doc = await loadPdfDocument(bytes);
  change(doc);
  return new Uint8Array(await doc.save());
}

/** Turns the pages by `delta` degrees (a multiple of 90). */
export function rotatePages(
  bytes: Uint8Array,
  pages: number[],
  delta: number
): Promise<Uint8Array> {
  return edit(bytes, (doc) => {
    for (const index of pages) {
      const page = doc.getPage(index);
      const angle = (((page.getRotation().angle + delta) % 360) + 360) % 360;
      page.setRotation(degrees(angle));
    }
  });
}

export function deletePages(
  bytes: Uint8Array,
  pages: number[]
): Promise<Uint8Array> {
  return edit(bytes, (doc) => {
    if (pages.length >= doc.getPageCount()) {
      throw new Error('A document keeps at least one page');
    }
    for (const index of [...pages].sort((a, b) => b - a)) {
      doc.removePage(index);
    }
  });
}

/**
 * Puts the pages in `order` (original positions). The same page objects
 * are moved, so links, form fields and annotations stay with them.
 */
export function reorderPages(
  bytes: Uint8Array,
  order: number[]
): Promise<Uint8Array> {
  return edit(bytes, (doc) => {
    const pages = order.map((index) => doc.getPage(index));
    for (let i = doc.getPageCount() - 1; i >= 0; i--) doc.removePage(i);
    for (const page of pages) doc.addPage(page);
  });
}

/** A blank page, the size of the page before it, at position `at`. */
export function insertBlankPage(
  bytes: Uint8Array,
  at: number
): Promise<Uint8Array> {
  return edit(bytes, (doc) => {
    const count = doc.getPageCount();
    const model =
      count > 0 ? doc.getPage(Math.min(Math.max(at - 1, 0), count - 1)) : null;
    const { width, height } = model?.getSize() ?? {
      width: 595.28,
      height: 841.89,
    };
    const turned = model ? model.getRotation().angle % 180 !== 0 : false;
    // A turned page shows its sides swapped; the new page looks the same.
    doc.insertPage(
      Math.min(at, count),
      turned ? [height, width] : [width, height]
    );
  });
}

/** Inserts all pages of `sourcePdfBytes` into `bytes` at zero-based index `at`. */
export async function insertPdfPages(
  bytes: Uint8Array,
  sourcePdfBytes: Uint8Array,
  at: number
): Promise<{ bytes: Uint8Array; insertedCount: number }> {
  const targetDoc = await loadPdfDocument(bytes);
  const sourceDoc = await loadPdfDocument(sourcePdfBytes);
  const indices = sourceDoc.getPageIndices();
  const copied = await targetDoc.copyPages(sourceDoc, indices);
  const insertAt = Math.min(Math.max(0, at), targetDoc.getPageCount());
  copied.forEach((page, idx) => {
    targetDoc.insertPage(insertAt + idx, page);
  });
  return {
    bytes: new Uint8Array(await targetDoc.save()),
    insertedCount: copied.length,
  };
}

/** Inserts PNG/JPEG images as full pages at zero-based index `at`. */
export async function insertImagePages(
  bytes: Uint8Array,
  images: Array<{ bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' }>,
  at: number
): Promise<{ bytes: Uint8Array; insertedCount: number }> {
  const doc = await loadPdfDocument(bytes);
  let insertAt = Math.min(Math.max(0, at), doc.getPageCount());
  let insertedCount = 0;

  for (const item of images) {
    const embedded =
      item.mime === 'image/jpeg'
        ? await doc.embedJpg(item.bytes)
        : await doc.embedPng(item.bytes);
    const maxW = 595.28;
    const maxH = 841.89;
    const ratio = embedded.width > 0 && embedded.height > 0
      ? Math.min(1, maxW / embedded.width, maxH / embedded.height)
      : 1;
    const width = Math.max(72, embedded.width * ratio);
    const height = Math.max(72, embedded.height * ratio);
    const page = doc.insertPage(insertAt, [width, height]);
    page.drawImage(embedded, { x: 0, y: 0, width, height });
    insertAt++;
    insertedCount++;
  }

  return {
    bytes: new Uint8Array(await doc.save()),
    insertedCount,
  };
}
