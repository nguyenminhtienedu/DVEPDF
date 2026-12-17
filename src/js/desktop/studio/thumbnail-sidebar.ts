/**
 * Enhances PDF.js's left thumbnail sidebar ("Đọc") so users can delete pages,
 * move pages up/down, rotate pages, insert blank pages, drag-and-drop to
 * reorder thumbnails, and drag-and-drop PDF or image files from disk directly
 * into the page list. Every edit flows through Studio's undoable history.
 */
import { ds } from '../strings.js';
import {
  VIEWER_PAGES_EVENT,
  type ViewerDocuments,
} from '../../logic/viewer-document.js';
import { VIEWER_TABS_EVENT } from '../../logic/view-pdf-events.js';
import {
  deletePages,
  insertImagePages,
  insertPdfPages,
  reorderPages,
  rotatePages,
} from './page-ops.js';
import { isSameOrder, movePages } from './page-selection.js';
import type { StudioApi } from './studio.js';

const THUMB_DRAG_MIME = 'application/x-cit-thumb-page';

async function fileToWebpPngBytes(file: File): Promise<Uint8Array> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const node = new Image();
      node.onload = () => resolve(node);
      node.onerror = () => reject(new Error('Image load failed'));
      node.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    ctx.drawImage(img, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png')
    );
    if (!blob) throw new Error('Failed converting image to PNG');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function isSupportedInsertFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    file.type === 'application/pdf' ||
    lower.endsWith('.pdf') ||
    file.type === 'image/png' ||
    file.type === 'image/jpeg' ||
    file.type === 'image/webp' ||
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.webp')
  );
}

export async function insertDroppedFilesAt(
  studio: StudioApi,
  files: File[],
  atZeroBased: number
): Promise<number> {
  const supported = files.filter(isSupportedInsertFile);
  if (supported.length === 0) return 0;

  let cursor = atZeroBased;
  let totalInserted = 0;

  await studio.apply(
    ds('thumbInsertedStep', { n: supported.length }),
    async (bytes) => {
      let working = bytes;
      for (const file of supported) {
        const lower = file.name.toLowerCase();
        if (file.type === 'application/pdf' || lower.endsWith('.pdf')) {
          const srcBytes = new Uint8Array(await file.arrayBuffer());
          const res = await insertPdfPages(working, srcBytes, cursor);
          working = res.bytes;
          cursor += res.insertedCount;
          totalInserted += res.insertedCount;
        } else {
          const isJpg =
            file.type === 'image/jpeg' ||
            lower.endsWith('.jpg') ||
            lower.endsWith('.jpeg');
          const isWebp =
            file.type === 'image/webp' || lower.endsWith('.webp');
          const imgBytes = isWebp
            ? await fileToWebpPngBytes(file)
            : new Uint8Array(await file.arrayBuffer());
          const res = await insertImagePages(
            working,
            [{ bytes: imgBytes, mime: isJpg ? 'image/jpeg' : 'image/png' }],
            cursor
          );
          working = res.bytes;
          cursor += res.insertedCount;
          totalInserted += res.insertedCount;
        }
      }
      return working;
    }
  );

  return totalInserted;
}

function createIconSvg(pathD: string): string {
  return `<svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="${pathD}"/></svg>`;
}

const ICONS = {
  up: createIconSvg(
    'M213.66 165.66a8 8 0 0 1-11.32 0L128 91.31 53.66 165.66a8 8 0 0 1-11.32-11.32l80-80a8 8 0 0 1 11.32 0l80 80a8 8 0 0 1 0 11.32Z'
  ),
  down: createIconSvg(
    'M213.66 101.66l-80 80a8 8 0 0 1-11.32 0l-80-80a8 8 0 0 1 11.32-11.32L128 164.69l74.34-74.35a8 8 0 0 1 11.32 11.32Z'
  ),
  rotate: createIconSvg(
    'M240 56v48a8 8 0 0 1-8 8H184a8 8 0 0 1 0-16h27.51l-18.88-18.88a88 88 0 1 0 1.48 123 8 8 0 1 1 11.66 11A104 104 0 1 1 204 65.81l20 20V56a8 8 0 0 1 16 0Z'
  ),
  trash: createIconSvg(
    'M216 48H176V40a24 24 0 0 0-24-24H104A24 24 0 0 0 80 40v8H40a8 8 0 0 0 0 16h8V208a16 16 0 0 0 16 16H192a16 16 0 0 0 16-16V64h8a8 8 0 0 0 0-16ZM96 40a8 8 0 0 1 8-8h48a8 8 0 0 1 8 8v8H96Zm96 168H64V64H192ZM112 104v64a8 8 0 0 1-16 0V104a8 8 0 0 1 16 0Zm48 0v64a8 8 0 0 1-16 0V104a8 8 0 0 1 16 0Z'
  ),
};

export function initThumbnailSidebar(options: {
  docs: ViewerDocuments;
  studio: StudioApi;
}): void {
  const { docs, studio } = options;
  const enhancedDocs = new WeakSet<Document>();

  const attachToActiveIframe = () => {
    const iframe = docs.activeIframe?.();
    if (!iframe) return;

    const setup = () => {
      const doc = iframe.contentDocument;
      const win = iframe.contentWindow as
        | (Window & {
            PDFViewerApplication?: {
              page?: number;
              pagesCount?: number;
              initializedPromise?: Promise<void>;
            };
          })
        | null;
      if (!doc || !win) return;

      const thumbView = doc.getElementById('thumbnailView');
      const sidebar = doc.getElementById('sidebarContainer');
      if (!thumbView || !sidebar) return;
      if (enhancedDocs.has(doc)) {
        decorateAll();
        return;
      }
      enhancedDocs.add(doc);

      const getPageCount = (): number =>
        win.PDFViewerApplication?.pagesCount ??
        thumbView.querySelectorAll('.thumbnail').length;

      // Subtle bottom dropzone inside #thumbnailView
      const dropzone = doc.createElement('div');
      dropzone.className = 'cit-thumb-dropzone';
      dropzone.textContent = ds('thumbDropHint');
      thumbView.append(dropzone);

      let dropIndicator: { thumb: HTMLElement; before: boolean } | null = null;
      const clearDropIndicator = () => {
        dropIndicator?.thumb.classList.remove(
          'cit-thumb-drop-before',
          'cit-thumb-drop-after'
        );
        dropIndicator = null;
        dropzone.classList.remove('cit-thumb-drag-over');
      };

      function decorateThumb(thumb: HTMLElement): void {
        if (thumb.dataset.citEnhanced === '1') {
          updateActionStates(thumb);
          return;
        }
        thumb.dataset.citEnhanced = '1';

        const pageNumber = Number(thumb.dataset.pageNumber);
        if (!Number.isFinite(pageNumber) || pageNumber < 1) return;

        const link = thumb.closest('a') ?? thumb;
        link.draggable = true;

        const actions = doc!.createElement('div');
        actions.className = 'cit-thumb-actions';

        const mkBtn = (
          key: keyof typeof ICONS,
          title: string,
          extraClass: string,
          onClick: () => void
        ) => {
          const btn = doc!.createElement('button');
          btn.type = 'button';
          btn.className = `cit-thumb-action-btn ${extraClass}`.trim();
          btn.title = title;
          btn.setAttribute('aria-label', title);
          btn.innerHTML = ICONS[key]; // eslint-disable-line no-unsanitized/property
          btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            onClick();
          });
          btn.addEventListener('mousedown', (e) => e.stopPropagation());
          return btn;
        };

        const upBtn = mkBtn('up', ds('thumbMoveUp'), 'cit-thumb-up', () => {
          const cur = Number(thumb.dataset.pageNumber);
          const count = getPageCount();
          if (studio.isBusy() || cur <= 1) return;
          const order = movePages(count, [cur - 1], cur - 2);
          if (isSameOrder(order)) return;
          void studio
            .apply(ds('gridStepMove', { pages: String(cur) }), (from) =>
              reorderPages(from, order)
            )
            .then((res) => {
              if (res.ok) docs.goToPage(cur - 1);
            });
        });

        const downBtn = mkBtn(
          'down',
          ds('thumbMoveDown'),
          'cit-thumb-down',
          () => {
            const cur = Number(thumb.dataset.pageNumber);
            const count = getPageCount();
            if (studio.isBusy() || cur >= count) return;
            const order = movePages(count, [cur - 1], cur + 1);
            if (isSameOrder(order)) return;
            void studio
              .apply(ds('gridStepMove', { pages: String(cur) }), (from) =>
                reorderPages(from, order)
              )
              .then((res) => {
                if (res.ok) docs.goToPage(cur + 1);
              });
          }
        );

        const rotateBtn = mkBtn(
          'rotate',
          ds('thumbRotate'),
          'cit-thumb-rotate',
          () => {
            const cur = Number(thumb.dataset.pageNumber);
            if (studio.isBusy()) return;
            void studio.apply(
              ds('gridStepRotateRight', { pages: String(cur) }),
              (from) => rotatePages(from, [cur - 1], 90)
            );
          }
        );

        const deleteBtn = mkBtn(
          'trash',
          ds('thumbDelete'),
          'cit-thumb-action-danger cit-thumb-del',
          () => {
            const cur = Number(thumb.dataset.pageNumber);
            const count = getPageCount();
            if (studio.isBusy() || count <= 1) return;
            void studio
              .apply(ds('gridStepDelete', { pages: String(cur) }), (from) =>
                deletePages(from, [cur - 1])
              )
              .then((res) => {
                if (res.ok) {
                  docs.goToPage(Math.min(cur, count - 1));
                }
              });
          }
        );

        actions.append(upBtn, downBtn, rotateBtn, deleteBtn);
        thumb.append(actions);
        updateActionStates(thumb);
      }

      function updateActionStates(thumb: HTMLElement): void {
        const cur = Number(thumb.dataset.pageNumber);
        const count = getPageCount();
        const up = thumb.querySelector<HTMLButtonElement>('.cit-thumb-up');
        const down = thumb.querySelector<HTMLButtonElement>('.cit-thumb-down');
        const del = thumb.querySelector<HTMLButtonElement>('.cit-thumb-del');
        if (up) up.disabled = cur <= 1;
        if (down) down.disabled = cur >= count;
        if (del) del.disabled = count <= 1;
      }

      function decorateAll(): void {
        if (thumbView.lastElementChild !== dropzone) {
          thumbView.append(dropzone);
        }
        thumbView
          .querySelectorAll<HTMLElement>('.thumbnail[data-page-number]')
          .forEach(decorateThumb);
      }

      let queued = false;
      const observer = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        win.requestAnimationFrame(() => {
          queued = false;
          decorateAll();
        });
      });
      observer.observe(thumbView, { childList: true, subtree: true });
      decorateAll();

      // Drag start on thumbnails to reorder
      thumbView.addEventListener(
        'dragstart',
        (e) => {
          const target = e.target as HTMLElement | null;
          const thumb = target?.closest<HTMLElement>(
            '.thumbnail[data-page-number]'
          ) ??
            target
              ?.closest('a')
              ?.querySelector<HTMLElement>('.thumbnail[data-page-number]');
          if (!thumb || studio.isBusy()) return;
          const pageNum = thumb.dataset.pageNumber;
          if (!pageNum) return;
          e.dataTransfer?.setData(THUMB_DRAG_MIME, pageNum);
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        },
        true
      );

      thumbView.addEventListener(
        'dragover',
        (e) => {
          const types = Array.from(e.dataTransfer?.types ?? []);
          const isInternal = types.includes(THUMB_DRAG_MIME);
          const isFiles = types.includes('Files');
          if (!isInternal && !isFiles) return;

          e.preventDefault();
          e.stopPropagation();
          if (e.dataTransfer) {
            e.dataTransfer.dropEffect = isInternal ? 'move' : 'copy';
          }

          const target = e.target as HTMLElement | null;
          const thumb =
            target?.closest<HTMLElement>('.thumbnail[data-page-number]') ??
            target
              ?.closest('a')
              ?.querySelector<HTMLElement>('.thumbnail[data-page-number]');
          if (thumb) {
            const box = thumb.getBoundingClientRect();
            const before = e.clientY < box.top + box.height / 2;
            if (
              dropIndicator?.thumb === thumb &&
              dropIndicator.before === before
            ) {
              return;
            }
            clearDropIndicator();
            dropIndicator = { thumb, before };
            thumb.classList.add(
              before ? 'cit-thumb-drop-before' : 'cit-thumb-drop-after'
            );
          } else if (isFiles) {
            clearDropIndicator();
            dropzone.classList.add('cit-thumb-drag-over');
          }
        },
        true
      );

      thumbView.addEventListener(
        'dragleave',
        (e) => {
          if (!thumbView.contains(e.relatedTarget as Node | null)) {
            clearDropIndicator();
          }
        },
        true
      );

      thumbView.addEventListener('dragend', () => clearDropIndicator(), true);

      thumbView.addEventListener(
        'drop',
        (e) => {
          const types = Array.from(e.dataTransfer?.types ?? []);
          const isInternal = types.includes(THUMB_DRAG_MIME);
          const files = Array.from(e.dataTransfer?.files ?? []);
          if (!isInternal && files.length === 0) return;

          e.preventDefault();
          e.stopPropagation();

          const indicator = dropIndicator;
          const count = getPageCount();
          clearDropIndicator();

          if (studio.isBusy()) return;

          if (isInternal) {
            const fromPage = Number(
              e.dataTransfer?.getData(THUMB_DRAG_MIME) || '0'
            );
            if (!fromPage || !indicator) return;
            const targetThumbPage = Number(
              indicator.thumb.dataset.pageNumber || '1'
            );
            const targetPos =
              targetThumbPage - 1 + (indicator.before ? 0 : 1);
            const order = movePages(count, [fromPage - 1], targetPos);
            if (isSameOrder(order)) return;
            const destPage = order.indexOf(fromPage - 1) + 1;
            void studio
              .apply(ds('gridStepMove', { pages: String(fromPage) }), (from) =>
                reorderPages(from, order)
              )
              .then((res) => {
                if (res.ok && destPage > 0) docs.goToPage(destPage);
              });
            return;
          }

          if (files.length > 0) {
            const targetPos = indicator
              ? Number(indicator.thumb.dataset.pageNumber || String(count)) -
                1 +
                (indicator.before ? 0 : 1)
              : count;
            void insertDroppedFilesAt(studio, files, targetPos).then(
              (added) => {
                if (added > 0) docs.goToPage(targetPos + 1);
              }
            );
          }
        },
        true
      );
    };

    const doc = iframe.contentDocument;
    if (doc?.readyState === 'complete' && doc.getElementById('thumbnailView')) {
      setup();
    } else {
      iframe.addEventListener('load', setup, { once: true });
    }
  };

  document.addEventListener(VIEWER_TABS_EVENT, attachToActiveIframe);
  document.addEventListener(VIEWER_PAGES_EVENT, attachToActiveIframe);
  attachToActiveIframe();
}
