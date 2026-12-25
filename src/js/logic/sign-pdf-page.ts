import { createIcons, icons } from 'lucide';
import { showAlert, showLoader, hideLoader } from '../ui.js';
import {
  readFileAsArrayBuffer,
  formatBytes,
  downloadFile,
} from '../utils/helpers.js';
import { loadPdfWithPasswordPrompt } from '../utils/password-prompt.js';
import { getLanguageFromUrl, t } from '../i18n/i18n';
import { loadPdfDocument } from '../utils/load-pdf-document.js';
import { flattenAnnotations } from '../utils/flatten-annotations.js';
import { pdfjsLocale } from './pdf-viewer-chrome.js';
import {
  drawSignImages,
  prepareSignImage,
  type PreparedSignImage,
  type SignImagePlacement,
} from './sign-images.js';
import {
  deleteSavedSignImage,
  listSavedSignImages,
  saveSignImage,
  type SavedSignImage,
  type SavedSignKind,
} from './sign-library.js';
import {
  COMMENT_PRESETS,
  DEFAULT_COMMENT_STYLE,
  drawSignComments,
  type CommentAlign,
  type CommentBorderStyle,
  type CommentFontFamily,
  type SignCommentPlacement,
  type SignCommentStyle,
} from './sign-comments.js';
import type { SignState, PDFViewerWindow } from '@/types';

interface ViewerOptions {
  set(name: string, value: unknown): void;
}

// The viewer announces itself on this document before it reads its options:
// the moment to give it the app's language, or it follows the OS.
document.addEventListener('webviewerloaded', (event) => {
  const source = (
    event as CustomEvent<{
      source: Window & { PDFViewerApplicationOptions?: ViewerOptions };
    }>
  ).detail?.source;
  source?.PDFViewerApplicationOptions?.set('localeProperties', {
    lang: pdfjsLocale(getLanguageFromUrl()),
  });
});

/** A colour signature or stamp placed on a page (see sign-images.ts). */
interface PlacedImage extends Omit<SignImagePlacement, 'png'> {
  image: PreparedSignImage;
  element: HTMLElement | null;
}

const placedImages: PlacedImage[] = [];
// A new image starts this wide, as a share of the page width.
const NEW_IMAGE_WIDTH = 0.28;

interface PlacedComment extends SignCommentPlacement {
  id: number;
  element: HTMLElement | null;
  editor: HTMLElement | null;
}

const placedComments: PlacedComment[] = [];
const pagePdfWidths = new Map<number, number>();
let nextCommentId = 1;
let selectedComment: PlacedComment | null = null;
let placingComment = false;
let lastCommentStyle: SignCommentStyle = { ...DEFAULT_COMMENT_STYLE };

const OVERLAY_CSS = `
#editorModeButtons, #editorModeSeparator, #printButton, #downloadButton, #secondaryToolbarToggle, #secondaryToolbar { display: none !important; }
.cit-sign-layer { position: absolute; inset: 0; z-index: 100; pointer-events: none; }
.cit-sign-image { position: absolute; pointer-events: auto; cursor: move; touch-action: none; }
.cit-sign-image.selected { outline: 1.5px dashed rgba(11, 121, 247, 0.95); }
.cit-sign-image:not(.selected) .cit-sign-resize, .cit-sign-image:not(.selected) .cit-sign-delete { display: none; }
.cit-sign-image img { display: block; width: 100%; height: 100%; pointer-events: none; user-select: none; }
.cit-sign-image .cit-sign-resize { position: absolute; right: -7px; bottom: -7px; width: 14px; height: 14px; border-radius: 3px; background: #0b79f7; border: 2px solid #fff; cursor: nwse-resize; }
.cit-sign-image .cit-sign-delete { position: absolute; right: -11px; top: -11px; width: 22px; height: 22px; border-radius: 50%; border: 0; background: #dc2626; color: #fff; font: 600 14px/22px sans-serif; text-align: center; padding: 0; cursor: pointer; }
.cit-dialog-preview { position: absolute; inset: 12px; width: calc(100% - 24px); height: calc(100% - 24px); object-fit: contain; pointer-events: none; }
.cit-saved-sign .toolbarAddSignatureButton > img { display: inline-block; height: 100%; aspect-ratio: 1; object-fit: contain; flex: none; padding: 4px; box-sizing: border-box; border-radius: 4px; background-color: var(--signature-bg); }
body.cit-placing-comment .page { cursor: crosshair !important; }
.cit-comment-box { position: absolute; pointer-events: auto; box-sizing: border-box; min-width: 48px; }
.cit-comment-box.selected { outline: 1.5px dashed #0b79f7; outline-offset: 2px; }
.cit-comment-box:not(.selected) .cit-comment-drag,
.cit-comment-box:not(.selected) .cit-comment-resize-e,
.cit-comment-box:not(.selected) .cit-comment-resize-se,
.cit-comment-box:not(.selected) .cit-comment-delete { display: none; }
.cit-comment-drag { position: absolute; left: 0; top: -20px; height: 18px; padding: 0 7px; border-radius: 4px 4px 0 0; background: #1d4ed8; color: #fff; font: 600 11px/18px system-ui, sans-serif; cursor: move; user-select: none; white-space: nowrap; }
.cit-comment-editor { width: 100%; min-height: 100%; outline: none; white-space: pre-wrap; word-break: break-word; box-sizing: border-box; cursor: text; }
.cit-comment-editor:empty::before { content: attr(data-placeholder); opacity: 0.45; pointer-events: none; }
.cit-comment-resize-e { position: absolute; right: -6px; top: 50%; transform: translateY(-50%); width: 10px; height: 22px; border-radius: 3px; background: #0b79f7; border: 2px solid #fff; cursor: ew-resize; }
.cit-comment-resize-se { position: absolute; right: -7px; bottom: -7px; width: 14px; height: 14px; border-radius: 3px; background: #0b79f7; border: 2px solid #fff; cursor: nwse-resize; }
.cit-comment-delete { position: absolute; right: -11px; top: -11px; width: 22px; height: 22px; border-radius: 50%; border: 0; background: #dc2626; color: #fff; font: 600 14px/22px sans-serif; text-align: center; padding: 0; cursor: pointer; z-index: 2; }
`;

const signState: SignState = {
  file: null,
  pdfDoc: null,
  viewerIframe: null,
  viewerReady: false,
  blobUrl: null,
};

function initializePage() {
  createIcons({ icons });

  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  const dropZone = document.getElementById('drop-zone');
  const processBtn = document.getElementById('process-btn');

  if (fileInput) {
    fileInput.addEventListener('change', handleFileUpload);
  }

  if (dropZone) {
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('bg-gray-700');
    });

    dropZone.addEventListener('dragleave', () => {
      dropZone.classList.remove('bg-gray-700');
    });

    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('bg-gray-700');
      const droppedFiles = e.dataTransfer?.files;
      if (droppedFiles && droppedFiles.length > 0) {
        handleFile(droppedFiles[0]);
      }
    });

    // Clear value on click to allow re-selecting the same file
    fileInput?.addEventListener('click', () => {
      if (fileInput) fileInput.value = '';
    });
  }

  if (processBtn) {
    processBtn.addEventListener('click', applyAndSaveSignatures);
  }

  const imageInput = document.getElementById(
    'sign-image-input'
  ) as HTMLInputElement | null;
  document.getElementById('sign-image-btn')?.addEventListener('click', () => {
    if (!signState.viewerReady) return;
    openSignImageModal();
  });
  imageInput?.addEventListener('change', () => {
    const file = imageInput.files?.[0];
    imageInput.value = '';
    if (file) void insertSignImage(file);
  });

  initSignImageModal();

  document.getElementById('draw-sign-btn')?.addEventListener('click', () => {
    if (!signState.viewerReady) return;
    openHandSignModal();
  });

  initHandSignModal();

  document.getElementById('add-comment-btn')?.addEventListener('click', () => {
    setCommentPlacementMode(!placingComment);
  });

  initCommentFormatBar();

  document.getElementById('back-to-tools')?.addEventListener('click', () => {
    cleanup();
    window.location.href = import.meta.env.BASE_URL;
  });
}

function handleFileUpload(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.files && input.files.length > 0) {
    handleFile(input.files[0]);
  }
}

function handleFile(file: File) {
  if (
    file.type !== 'application/pdf' &&
    !file.name.toLowerCase().endsWith('.pdf')
  ) {
    showAlert('Invalid File', 'Please select a PDF file.');
    return;
  }

  signState.file = file;
  updateFileDisplay();
  setupSignTool();
}

async function updateFileDisplay() {
  const fileDisplayArea = document.getElementById('file-display-area');

  if (!fileDisplayArea || !signState.file) return;

  fileDisplayArea.innerHTML = '';

  const fileDiv = document.createElement('div');
  fileDiv.className =
    'flex items-center justify-between bg-gray-700 p-3 rounded-lg';

  const infoContainer = document.createElement('div');
  infoContainer.className = 'flex flex-col flex-1 min-w-0';

  const nameSpan = document.createElement('div');
  nameSpan.className = 'truncate font-medium text-gray-200 text-sm mb-1';
  nameSpan.textContent = signState.file.name;

  const metaSpan = document.createElement('div');
  metaSpan.className = 'text-xs text-gray-400';
  metaSpan.textContent = `${formatBytes(signState.file.size)} • ${t('common.loadingPageCount')}`;

  infoContainer.append(nameSpan, metaSpan);

  const removeBtn = document.createElement('button');
  removeBtn.className = 'ml-4 text-red-400 hover:text-red-300 flex-shrink-0';
  removeBtn.innerHTML = '<i data-lucide="trash-2" class="w-4 h-4"></i>';
  removeBtn.onclick = () => {
    signState.file = null;
    signState.pdfDoc = null;
    fileDisplayArea.innerHTML = '';
    document.getElementById('signature-editor')?.classList.add('hidden');
  };

  fileDiv.append(infoContainer, removeBtn);
  fileDisplayArea.appendChild(fileDiv);
  createIcons({ icons });

  const result = await loadPdfWithPasswordPrompt(signState.file);
  if (!result) {
    signState.file = null;
    signState.pdfDoc = null;
    fileDisplayArea.innerHTML = '';
    document.getElementById('signature-editor')?.classList.add('hidden');
    return;
  }
  signState.file = result.file;
  nameSpan.textContent = result.file.name;
  metaSpan.textContent = `${formatBytes(result.file.size)} • ${result.pdf.numPages} pages`;
  result.pdf.destroy();
}

async function setupSignTool() {
  const signatureEditor = document.getElementById('signature-editor');
  if (signatureEditor) {
    signatureEditor.classList.remove('hidden');
  }

  showLoader('Loading PDF viewer...');

  const container = document.getElementById('canvas-container-sign');
  if (!container) {
    console.error('Sign tool canvas container not found');
    hideLoader();
    return;
  }

  if (!signState.file) {
    console.error('No file loaded for signing');
    hideLoader();
    return;
  }

  container.textContent = '';
  const iframe = document.createElement('iframe');
  iframe.style.width = '100%';
  iframe.style.height = '100%';
  iframe.style.border = 'none';
  container.appendChild(iframe);
  signState.viewerIframe = iframe;

  const pdfBytes = await readFileAsArrayBuffer(signState.file);
  const blob = new Blob([new Uint8Array(pdfBytes as ArrayBuffer)], {
    type: 'application/pdf',
  });
  signState.blobUrl = URL.createObjectURL(blob);

  try {
    const existingPrefsRaw = localStorage.getItem('pdfjs.preferences');
    const existingPrefs: Record<string, unknown> = existingPrefsRaw
      ? JSON.parse(existingPrefsRaw)
      : {};
    delete existingPrefs.annotationEditorMode;
    const newPrefs = {
      ...existingPrefs,
      annotationEditorMode: 0,
      enableSignatureEditor: false,
      enablePermissions: false,
    };
    localStorage.setItem('pdfjs.preferences', JSON.stringify(newPrefs));
  } catch (e) {
    console.warn('Failed to update pdfjs.preferences in localStorage', e);
  }

  const viewerUrl = new URL(
    `${import.meta.env.BASE_URL}pdfjs-viewer/viewer.html`,
    window.location.origin
  );
  const query = new URLSearchParams({ file: signState.blobUrl });
  iframe.src = `${viewerUrl.toString()}?${query.toString()}`;

  iframe.onload = () => {
    hideLoader();
    signState.viewerReady = true;
    try {
      const viewerWindow = iframe.contentWindow as PDFViewerWindow | null;
      if (viewerWindow && viewerWindow.PDFViewerApplication) {
        const app = viewerWindow.PDFViewerApplication;
        const doc = viewerWindow.document;
        const syncViewerTheme = () => {
          doc.documentElement.style.colorScheme =
            document.documentElement.dataset.theme === 'light'
              ? 'light'
              : 'dark';
        };
        syncViewerTheme();
        document.addEventListener('cit:theme-change', syncViewerTheme);
        const style = doc.createElement('style');
        style.textContent = OVERLAY_CSS;
        doc.head.append(style);
        routeViewerSave(viewerWindow, doc);
        trackSelection(doc);
        // PDF.js clears a page's own nodes when it redraws it.
        let attachedRender = false;
        const attachPageRender = () => {
          const bus = (
            app as unknown as {
              eventBus?: {
                _on?: (n: string, cb: () => void) => void;
                on?: (n: string, cb: () => void) => void;
              };
            }
          ).eventBus;
          if (attachedRender || !bus) return;
          attachedRender = true;
          const redrawOverlays = () => {
            for (const item of placedImages) showPlacedImage(item);
            for (const item of placedComments) showPlacedComment(item);
          };
          if (typeof bus.on === 'function') bus.on('pagerendered', redrawOverlays);
          else bus._on?.('pagerendered', redrawOverlays);
        };
        attachPageRender();
        void (
          app as unknown as { initializedPromise?: Promise<void> }
        ).initializedPromise?.then(attachPageRender);
        setupCommentPlacement(doc);
      }
    } catch (e) {
      console.error('Could not initialize PDF.js viewer for signing:', e);
    }

    const saveBtn = document.getElementById(
      'process-btn'
    ) as HTMLButtonElement | null;
    if (saveBtn) {
      saveBtn.style.display = '';
    }
  };
}

async function buildExportPdfBytes(): Promise<{
  bytes: Uint8Array;
  fileName: string;
} | null> {
  if (!signState.viewerReady || !signState.viewerIframe) {
    return null;
  }
  const viewerWindow = signState.viewerIframe
    .contentWindow as PDFViewerWindow | null;
  if (!viewerWindow || !viewerWindow.PDFViewerApplication) {
    return null;
  }

  const app = viewerWindow.PDFViewerApplication;
  const flattenCheckbox = document.getElementById(
    'flatten-signature-toggle'
  ) as HTMLInputElement | null;
  const shouldFlatten = flattenCheckbox?.checked;

  const rawPdfBytes = await app.pdfDocument.saveDocument(
    app.pdfDocument.annotationStorage
  );
  const withImages = await drawSignImages(
    new Uint8Array(rawPdfBytes),
    placedImages.map((item) => ({
      pageIndex: item.pageIndex,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      png: item.image.png,
    }))
  );
  let pdfBytes = await drawSignComments(
    withImages,
    placedComments.map((item) => ({
      pageIndex: item.pageIndex,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      text: item.text,
      fontFamily: item.fontFamily,
      fontSize: item.fontSize,
      bold: item.bold,
      italic: item.italic,
      underline: item.underline,
      align: item.align,
      color: item.color,
      lineHeight: item.lineHeight,
      letterSpacing: item.letterSpacing,
      padding: item.padding,
      bgColor: item.bgColor,
      bgOpacity: item.bgOpacity,
      borderStyle: item.borderStyle,
      borderWidth: item.borderWidth,
      borderColor: item.borderColor,
    }))
  );

  if (shouldFlatten) {
    const pdfDoc = await loadPdfDocument(pdfBytes);
    try {
      pdfDoc.getForm().flatten();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!msg.includes('getForm')) {
        throw e;
      }
    }
    try {
      flattenAnnotations(pdfDoc);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn('Could not flatten annotations:', msg);
    }
    pdfBytes = new Uint8Array(await pdfDoc.save());
  }

  return {
    bytes: pdfBytes,
    fileName: signState.file?.name || 'document.pdf',
  };
}

async function applyAndSaveSignatures() {
  if (!signState.viewerReady || !signState.viewerIframe) {
    showAlert('Viewer not ready', 'Please wait for the PDF viewer to load.');
    return;
  }

  try {
    const flattenCheckbox = document.getElementById(
      'flatten-signature-toggle'
    ) as HTMLInputElement | null;
    const shouldFlatten = flattenCheckbox?.checked;

    showLoader(
      shouldFlatten ? 'Flattening and saving PDF...' : 'Saving signed PDF...'
    );
    const exported = await buildExportPdfBytes();
    if (!exported) {
      hideLoader();
      showAlert('Viewer not ready', 'The PDF viewer is still initializing.');
      return;
    }

    downloadFile(
      new Blob([new Uint8Array(exported.bytes)], { type: 'application/pdf' }),
      exported.fileName
    );
    hideLoader();
    if (!(typeof window !== 'undefined' && 'bentoDesktop' in window)) {
      showAlert(
        'Success',
        shouldFlatten
          ? 'Signed PDF saved successfully!'
          : 'Signed PDF downloaded successfully!',
        'success',
        () => {
          resetState();
        }
      );
    }
  } catch (error) {
    console.error('Failed to export the signed PDF:', error);
    hideLoader();
    showAlert(
      'Export failed',
      'Could not export the signed PDF. Please try again.'
    );
  }
}

function resetState() {
  cleanup();
  signState.file = null;
  signState.viewerIframe = null;
  signState.viewerReady = false;

  const signatureEditor = document.getElementById('signature-editor');
  if (signatureEditor) {
    signatureEditor.classList.add('hidden');
  }

  const container = document.getElementById('canvas-container-sign');
  if (container) {
    container.textContent = '';
  }

  const fileDisplayArea = document.getElementById('file-display-area');
  if (fileDisplayArea) {
    fileDisplayArea.innerHTML = '';
  }

  const processBtn = document.getElementById(
    'process-btn'
  ) as HTMLButtonElement | null;
  if (processBtn) {
    processBtn.style.display = 'none';
  }

  const flattenCheckbox = document.getElementById(
    'flatten-signature-toggle'
  ) as HTMLInputElement | null;
  if (flattenCheckbox) {
    flattenCheckbox.checked = false;
  }
}

function cleanup() {
  if (signState.blobUrl) {
    URL.revokeObjectURL(signState.blobUrl);
    signState.blobUrl = null;
  }
  for (const item of placedImages.splice(0)) {
    item.element?.remove();
    URL.revokeObjectURL(item.image.url);
  }
  for (const item of placedComments.splice(0)) {
    item.element?.remove();
  }
  selectedComment = null;
  placingComment = false;
  pagePdfWidths.clear();
  updateCommentFormatBar();
}

function viewerParts() {
  const win = signState.viewerIframe?.contentWindow as
    | (PDFViewerWindow & {
      PDFViewerApplication?: {
        page?: number;
        pdfDocument?: {
          getPage(
            pageNumber: number
          ): Promise<{ getViewport(opts: { scale: number }): { width: number } }>;
        };
        l10n?: { translate(element: Element): Promise<void> };
      };
    })
    | null;
  const doc = signState.viewerIframe?.contentDocument;
  return win && doc ? { win, doc } : null;
}

function pageElement(doc: Document, pageIndex: number): HTMLElement | null {
  return doc.querySelector<HTMLElement>(
    `.page[data-page-number="${pageIndex + 1}"]`
  );
}

/** Puts an image on its page (again, after PDF.js redrew the page). */
function showPlacedImage(item: PlacedImage): void {
  const parts = viewerParts();
  if (!parts) return;
  const page = pageElement(parts.doc, item.pageIndex);
  if (!page) return;
  let layer = page.querySelector<HTMLElement>(':scope > .cit-sign-layer');
  if (!layer) {
    layer = parts.doc.createElement('div');
    layer.className = 'cit-sign-layer';
    page.append(layer);
  }
  if (!item.element) item.element = buildPlacedImage(parts.doc, item);
  if (item.element.parentElement !== layer) layer.append(item.element);
  Object.assign(item.element.style, {
    left: `${item.x * 100}%`,
    top: `${item.y * 100}%`,
    width: `${item.width * 100}%`,
    height: `${item.height * 100}%`,
  });
}

function buildPlacedImage(doc: Document, item: PlacedImage): HTMLElement {
  const box = doc.createElement('div');
  box.className = 'cit-sign-image';
  const img = doc.createElement('img');
  img.src = item.image.url;
  img.alt = '';
  const resize = doc.createElement('span');
  resize.className = 'cit-sign-resize';
  const remove = doc.createElement('button');
  remove.type = 'button';
  remove.className = 'cit-sign-delete';
  remove.textContent = '×';
  remove.title = 'Remove';
  remove.addEventListener('click', (event) => {
    event.stopPropagation();
    removePlacedImage(item);
  });
  box.append(img, resize, remove);

  // Drag to move, drag the corner to resize (keeping the proportions).
  box.addEventListener('pointerdown', (event) => {
    if (event.target === remove) return;
    event.preventDefault();
    event.stopPropagation();
    selectPlacedImage(item);
    const page = box.closest<HTMLElement>('.page');
    if (!page) return;
    const resizing = event.target === resize;
    const start = { x: event.clientX, y: event.clientY };
    const from = { ...item };
    const pageWidth = page.clientWidth;
    const pageHeight = page.clientHeight;
    const ratio = item.image.width / item.image.height;
    box.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => {
      const dx = (e.clientX - start.x) / pageWidth;
      const dy = (e.clientY - start.y) / pageHeight;
      if (resizing) {
        item.width = Math.min(1 - item.x, Math.max(0.03, from.width + dx));
        item.height = (item.width * pageWidth) / ratio / pageHeight;
      } else {
        item.x = Math.min(1 - item.width, Math.max(0, from.x + dx));
        item.y = Math.min(1 - item.height, Math.max(0, from.y + dy));
      }
      showPlacedImage(item);
    };
    const end = () => {
      box.removeEventListener('pointermove', move);
      box.removeEventListener('pointerup', end);
      box.removeEventListener('pointercancel', end);
    };
    box.addEventListener('pointermove', move);
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);
  });
  return box;
}

// ---- Handwritten Signature Pad Modal ("Ký tay") ----

interface HandPoint {
  x: number;
  y: number;
}

const handSignState: {
  strokes: HandPoint[][];
  color: string;
  width: number;
  refreshCanvas: () => void;
  refreshSaved: () => Promise<void>;
} = {
  strokes: [],
  color: '#1e3a8a',
  width: 3.2,
  refreshCanvas: () => { },
  refreshSaved: async () => { },
};

function drawHandStrokes(
  ctx: CanvasRenderingContext2D,
  strokes: HandPoint[][],
  offsetX: number,
  offsetY: number,
  scaleX: number,
  scaleY: number,
  color: string,
  lineWidth: number
): void {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const stroke of strokes) {
    if (stroke.length === 0) continue;
    if (stroke.length === 1) {
      const p = stroke[0];
      ctx.beginPath();
      ctx.arc(
        (p.x - offsetX) * scaleX,
        (p.y - offsetY) * scaleY,
        lineWidth / 2,
        0,
        Math.PI * 2
      );
      ctx.fill();
      continue;
    }

    ctx.beginPath();
    ctx.moveTo(
      (stroke[0].x - offsetX) * scaleX,
      (stroke[0].y - offsetY) * scaleY
    );
    for (let i = 1; i < stroke.length - 1; i++) {
      const p1 = stroke[i];
      const p2 = stroke[i + 1];
      const midX = ((p1.x + p2.x) / 2 - offsetX) * scaleX;
      const midY = ((p1.y + p2.y) / 2 - offsetY) * scaleY;
      ctx.quadraticCurveTo(
        (p1.x - offsetX) * scaleX,
        (p1.y - offsetY) * scaleY,
        midX,
        midY
      );
    }
    const last = stroke[stroke.length - 1];
    ctx.lineTo((last.x - offsetX) * scaleX, (last.y - offsetY) * scaleY);
    ctx.stroke();
  }
}

function openHandSignModal(): void {
  const modal = document.getElementById('hand-sign-modal');
  if (!modal) return;
  handSignState.strokes = [];
  modal.classList.remove('hidden');
  requestAnimationFrame(() => {
    handSignState.refreshCanvas();
    void pendingSaveWork.then(() => handSignState.refreshSaved());
  });
}

function closeHandSignModal(): void {
  document.getElementById('hand-sign-modal')?.classList.add('hidden');
}

function initHandSignModal(): void {
  const modal = document.getElementById('hand-sign-modal');
  const canvas = document.getElementById(
    'hand-sign-canvas'
  ) as HTMLCanvasElement | null;
  if (!modal || !canvas) return;

  const hint = document.getElementById('hand-sign-hint');
  const applyBtn = document.getElementById(
    'hand-sign-apply'
  ) as HTMLButtonElement | null;
  const colorInput = document.getElementById(
    'hand-sign-color'
  ) as HTMLInputElement | null;
  const widthSelect = document.getElementById(
    'hand-sign-width'
  ) as HTMLSelectElement | null;
  const saveCheck = document.getElementById(
    'hand-sign-save-check'
  ) as HTMLInputElement | null;
  const savedWrap = document.getElementById('hand-sign-saved-wrap');
  const savedList = document.getElementById('hand-sign-saved-list');

  let canvasCssWidth = 520;
  let canvasCssHeight = 208;
  let activeStroke: HandPoint[] | null = null;

  const updateControls = () => {
    const empty = handSignState.strokes.length === 0;
    hint?.classList.toggle('hidden', !empty);
    if (applyBtn) applyBtn.disabled = empty;
  };

  const redraw = () => {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    if (rect.width > 10 && rect.height > 10) {
      canvasCssWidth = rect.width;
      canvasCssHeight = rect.height;
    }
    const targetW = Math.round(canvasCssWidth * dpr);
    const targetH = Math.round(canvasCssHeight * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasCssWidth, canvasCssHeight);
    drawHandStrokes(
      ctx,
      handSignState.strokes,
      0,
      0,
      canvasCssWidth,
      canvasCssHeight,
      handSignState.color,
      handSignState.width
    );
    updateControls();
  };

  const refreshSaved = async () => {
    if (!savedWrap || !savedList) return;
    let saved: SavedSignImage[] = [];
    try {
      saved = await listSavedSignImages('hand');
    } catch (e) {
      console.warn('Could not load saved signatures:', e);
    }
    for (const oldImg of savedList.querySelectorAll('img')) {
      URL.revokeObjectURL(oldImg.src);
    }
    savedList.textContent = '';
    savedWrap.classList.toggle('hidden', saved.length === 0);
    for (const item of saved) {
      const card = document.createElement('div');
      card.className = 'hand-sign-saved-item';
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'hand-sign-saved-pick';
      pick.title = 'Bấm để chèn chữ ký này';
      const img = document.createElement('img');
      const url = URL.createObjectURL(
        new Blob([new Uint8Array(item.png)], { type: 'image/png' })
      );
      img.src = url;
      img.alt = item.name;
      pick.append(img);
      pick.addEventListener('click', () => {
        placeSignImage({
          png: item.png,
          width: item.width,
          height: item.height,
          url: URL.createObjectURL(
            new Blob([new Uint8Array(item.png)], { type: 'image/png' })
          ),
        });
        closeHandSignModal();
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'hand-sign-saved-del';
      del.textContent = '×';
      del.title = 'Xóa mẫu đã lưu';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        await deleteSavedSignImage(item.id).catch(() => { });
        await refreshSaved();
      });

      card.append(pick, del);
      savedList.append(card);
    }
  };

  handSignState.refreshCanvas = redraw;
  handSignState.refreshSaved = refreshSaved;

  const setColor = (hex: string) => {
    handSignState.color = hex;
    if (colorInput) colorInput.value = hex;
    modal.querySelectorAll<HTMLElement>('.hand-sign-swatch').forEach((sw) => {
      sw.classList.toggle(
        'active',
        sw.dataset.ink?.toLowerCase() === hex.toLowerCase()
      );
    });
    redraw();
  };

  modal.querySelectorAll<HTMLElement>('.hand-sign-swatch').forEach((sw) => {
    sw.addEventListener('click', () => {
      if (sw.dataset.ink) setColor(sw.dataset.ink);
    });
  });
  colorInput?.addEventListener('input', () => setColor(colorInput.value));
  widthSelect?.addEventListener('change', () => {
    handSignState.width = Number(widthSelect.value) || 3.2;
    redraw();
  });

  const pointFromEvent = (e: PointerEvent): HandPoint => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height))),
    };
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    activeStroke = [pointFromEvent(e)];
    handSignState.strokes.push(activeStroke);
    redraw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!activeStroke) return;
    activeStroke.push(pointFromEvent(e));
    redraw();
  });
  const finishStroke = () => {
    activeStroke = null;
  };
  canvas.addEventListener('pointerup', finishStroke);
  canvas.addEventListener('pointercancel', finishStroke);

  document.getElementById('hand-sign-clear')?.addEventListener('click', () => {
    handSignState.strokes = [];
    redraw();
  });
  document
    .getElementById('hand-sign-close')
    ?.addEventListener('click', closeHandSignModal);
  document
    .getElementById('hand-sign-cancel')
    ?.addEventListener('click', closeHandSignModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeHandSignModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
      closeHandSignModal();
    }
  });

  applyBtn?.addEventListener('click', async () => {
    if (handSignState.strokes.length === 0) return;

    let minX = canvasCssWidth;
    let minY = canvasCssHeight;
    let maxX = 0;
    let maxY = 0;
    for (const stroke of handSignState.strokes) {
      for (const p of stroke) {
        const px = p.x * canvasCssWidth;
        const py = p.y * canvasCssHeight;
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
    }

    const pad = Math.ceil(handSignState.width * 2 + 8);
    const cropX = Math.max(0, Math.floor(minX - pad));
    const cropY = Math.max(0, Math.floor(minY - pad));
    const cropW = Math.max(24, Math.ceil(maxX - minX + pad * 2));
    const cropH = Math.max(24, Math.ceil(maxY - minY + pad * 2));

    const exportScale = 3;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = Math.round(cropW * exportScale);
    outCanvas.height = Math.round(cropH * exportScale);
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) return;

    outCtx.scale(exportScale, exportScale);
    drawHandStrokes(
      outCtx,
      handSignState.strokes,
      cropX / canvasCssWidth,
      cropY / canvasCssHeight,
      canvasCssWidth,
      canvasCssHeight,
      handSignState.color,
      handSignState.width
    );

    const blob = await new Promise<Blob | null>((resolve) =>
      outCanvas.toBlob((b) => resolve(b), 'image/png')
    );
    if (blob) {
      const png = new Uint8Array(await blob.arrayBuffer());
      const prepared: PreparedSignImage = {
        png,
        width: outCanvas.width,
        height: outCanvas.height,
        url: URL.createObjectURL(blob),
      };

      closeHandSignModal();
      placeSignImage(prepared);
      if (saveCheck?.checked) {
        queueSignSave('Chữ ký tay', prepared, 'hand');
      }
    }
  });
}

// ---- Image Signature / Stamp Picker Modal ("Chèn ảnh chữ ký / dấu") ----

let pendingSaveWork: Promise<void> = Promise.resolve();

function queueSignSave(
  name: string,
  image: PreparedSignImage,
  kind: SavedSignKind
): void {
  pendingSaveWork = pendingSaveWork.then(async (): Promise<void> => {
    try {
      await saveSignImage(name, image, kind);
    } catch {
      // Ignore storage quota / IndexedDB failures without blocking signing.
    }
  });
}

const signImagePickerState: { refreshSaved: () => Promise<void> } = {
  refreshSaved: async () => { },
};

function openSignImageModal(): void {
  const modal = document.getElementById('sign-image-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  void pendingSaveWork.then(() => signImagePickerState.refreshSaved());
}

function closeSignImageModal(): void {
  document.getElementById('sign-image-modal')?.classList.add('hidden');
}

function initSignImageModal(): void {
  const modal = document.getElementById('sign-image-modal');
  const list = document.getElementById('sign-image-saved-list');
  const emptyHint = document.getElementById('sign-image-saved-empty');
  const imageInput = document.getElementById(
    'sign-image-input'
  ) as HTMLInputElement | null;
  if (!modal || !list || !emptyHint) return;

  const refreshSaved = async () => {
    let saved: SavedSignImage[] = [];
    try {
      saved = await listSavedSignImages('image');
    } catch (e) {
      console.warn('Could not load saved signature images:', e);
    }
    for (const oldImg of list.querySelectorAll('img')) {
      URL.revokeObjectURL(oldImg.src);
    }
    list.textContent = '';
    emptyHint.classList.toggle('hidden', saved.length > 0);
    for (const item of saved) {
      const card = document.createElement('div');
      card.className = 'sign-image-card';

      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'sign-image-card-pick';
      pick.title = `Chèn ${item.name}`;

      const preview = document.createElement('div');
      preview.className = 'sign-image-card-preview';
      const img = document.createElement('img');
      img.src = URL.createObjectURL(
        new Blob([new Uint8Array(item.png)], { type: 'image/png' })
      );
      img.alt = item.name;
      preview.append(img);

      const name = document.createElement('span');
      name.className = 'sign-image-card-name';
      name.textContent = item.name || 'Chữ ký / Con dấu';

      pick.append(preview, name);
      pick.addEventListener('click', () => {
        placeSignImage({
          png: item.png,
          width: item.width,
          height: item.height,
          url: URL.createObjectURL(
            new Blob([new Uint8Array(item.png)], { type: 'image/png' })
          ),
        });
        closeSignImageModal();
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'sign-image-card-del';
      del.textContent = '×';
      del.title = 'Xóa khỏi danh sách đã lưu';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        await deleteSavedSignImage(item.id).catch(() => { });
        await refreshSaved();
      });

      card.append(pick, del);
      list.append(card);
    }
  };

  signImagePickerState.refreshSaved = refreshSaved;

  document
    .getElementById('sign-image-pick-new')
    ?.addEventListener('click', () => {
      imageInput?.click();
    });
  document
    .getElementById('sign-image-modal-close')
    ?.addEventListener('click', closeSignImageModal);
  document
    .getElementById('sign-image-modal-cancel')
    ?.addEventListener('click', closeSignImageModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeSignImageModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
      closeSignImageModal();
    }
  });
}

/** Only the picture last touched shows its frame, resize and delete. */
function selectPlacedImage(item: PlacedImage | null): void {
  for (const other of placedImages) {
    other.element?.classList.toggle('selected', other === item);
  }
}

function removePlacedImage(item: PlacedImage): void {
  item.element?.remove();
  const index = placedImages.indexOf(item);
  if (index >= 0) placedImages.splice(index, 1);
  URL.revokeObjectURL(item.image.url);
}

/**
 * A click anywhere else in the viewer deselects, like PDF.js's own editors;
 * Delete or Backspace removes the selected picture.
 */
function trackSelection(doc: Document): void {
  doc.addEventListener(
    'pointerdown',
    (e) => {
      const target = e.target as Element | null;
      if (!target?.closest?.('.cit-sign-image')) selectPlacedImage(null);
      if (!target?.closest?.('.cit-comment-box')) selectPlacedComment(null);
    },
    true
  );
  doc.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && placingComment) {
      e.preventDefault();
      setCommentPlacementMode(false);
      return;
    }
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('input, textarea, [contenteditable="true"]')) return;
    const selected = placedImages.find((item) =>
      item.element?.classList.contains('selected')
    );
    if (selected) {
      e.preventDefault();
      e.stopPropagation();
      removePlacedImage(selected);
      return;
    }
    if (selectedComment) {
      e.preventDefault();
      e.stopPropagation();
      removePlacedComment(selectedComment);
    }
  });
}

/**
 * The viewer's own download button and Ctrl+S save only what PDF.js drew,
 * without the pictures the page placed. Both go through the tool's save.
 * Printing from the viewer would leave the pictures out too, so it waits
 * until they are saved into a file.
 */
function routeViewerSave(win: Window, doc: Document): void {
  const save = (e: Event): void => {
    e.stopImmediatePropagation();
    e.preventDefault();
    // The desktop app routes saves (over the opened file, or Save as); it
    // takes the request by cancelling this event.
    const request = new CustomEvent('cit:save-request', {
      cancelable: true,
      detail: { saveAs: e instanceof KeyboardEvent && e.shiftKey },
    });
    if (document.dispatchEvent(request)) void applyAndSaveSignatures();
  };
  const print = (e: Event): void => {
    if (!placedImages.length && !placedComments.length) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    showAlert(
      'Lưu tệp trước khi in',
      'Hãy lưu tệp PDF trước khi in để bao gồm đầy đủ chữ ký ảnh và khung ý kiến vừa thêm.'
    );
  };
  doc.addEventListener(
    'click',
    (e) => {
      const target = e.target as Element | null;
      if (target?.closest?.('#downloadButton, #secondaryDownload')) save(e);
      else if (target?.closest?.('#printButton, #secondaryPrint')) print(e);
    },
    true
  );
  win.addEventListener(
    'keydown',
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (e.shiftKey && key !== 's') return;
      if (key === 's') save(e);
      else if (key === 'p') print(e);
    },
    true
  );
}

function removeWhiteChecked(): boolean {
  return (
    (
      document.getElementById(
        'sign-image-clear-white'
      ) as HTMLInputElement | null
    )?.checked ?? true
  );
}

/** "Insert signature or stamp": a picture, kept in colour. */
async function insertSignImage(file: File): Promise<void> {
  let image: PreparedSignImage;
  try {
    image = await prepareSignImage(file, removeWhiteChecked());
  } catch (e) {
    console.error('Could not read the image:', e);
    showAlert('Invalid File', 'Please choose a PNG or JPG image.');
    return;
  }
  closeSignImageModal();
  placeSignImage(image);
  const label = file.name.replace(/\.[^.]+$/, '') || 'Chữ ký / Con dấu';
  queueSignSave(label, image, 'image');
}

/** Puts a prepared picture on the page being read, centred and selected. */
function placeSignImage(image: PreparedSignImage): void {
  const parts = viewerParts();
  if (!parts) {
    URL.revokeObjectURL(image.url);
    return;
  }
  const pageIndex = Math.max(
    0,
    (parts.win.PDFViewerApplication?.page ?? 1) - 1
  );
  const page = pageElement(parts.doc, pageIndex);
  const pageRatio = page ? page.clientWidth / page.clientHeight : 0.7;
  const width = NEW_IMAGE_WIDTH;
  const height = (width * pageRatio * image.height) / image.width;
  const item: PlacedImage = {
    pageIndex,
    x: (1 - width) / 2,
    y: Math.max(0, (1 - height) / 2),
    width,
    height: Math.min(height, 1),
    image,
    element: null,
  };
  placedImages.push(item);
  showPlacedImage(item);
  selectPlacedImage(item);
}

// ---- Rich Comment / Opinion Boxes ("Thêm ý kiến") ----

function commentScaleForPage(pageIndex: number, page: HTMLElement): number {
  const cached = pagePdfWidths.get(pageIndex);
  if (cached && cached > 0) return page.clientWidth / cached;
  const app = viewerParts()?.win.PDFViewerApplication;
  void app?.pdfDocument
    ?.getPage(pageIndex + 1)
    .then((pdfPage) => {
      const w = pdfPage.getViewport({ scale: 1 }).width;
      if (w > 0 && !pagePdfWidths.has(pageIndex)) {
        pagePdfWidths.set(pageIndex, w);
        for (const c of placedComments) {
          if (c.pageIndex === pageIndex) showPlacedComment(c);
        }
      }
    })
    .catch(() => { });
  return page.clientWidth / 595;
}

function hexToRgba(hex: string, opacity: number): string {
  const clean = /^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1] ?? 'ffffff';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

function cssFontFamily(family: CommentFontFamily): string {
  if (family === 'serif') return '"Times New Roman", Times, Georgia, serif';
  if (family === 'mono') return '"Courier New", Courier, monospace';
  return '"Liberation Sans", Arial, "Segoe UI", sans-serif';
}

function setCommentPlacementMode(active: boolean): void {
  placingComment = active;
  const doc = viewerParts()?.doc;
  if (doc) doc.body.classList.toggle('cit-placing-comment', active);
  document
    .getElementById('add-comment-btn')
    ?.setAttribute('aria-pressed', String(active));
  updateCommentFormatBar();
}

function setupCommentPlacement(doc: Document): void {
  doc.addEventListener(
    'click',
    (e) => {
      if (!placingComment) return;
      const target = e.target as Element | null;
      const page = target?.closest<HTMLElement>('.page');
      if (!page) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const pageNumber = Number(page.dataset.pageNumber) || 1;
      const rect = page.getBoundingClientRect();
      const relX = Math.max(
        0,
        Math.min(0.85, (e.clientX - rect.left) / Math.max(1, rect.width))
      );
      const relY = Math.max(
        0,
        Math.min(0.92, (e.clientY - rect.top) / Math.max(1, rect.height))
      );
      const width = Math.min(0.38, Math.max(0.18, 0.98 - relX));
      setCommentPlacementMode(false);
      createPlacedComment(pageNumber - 1, relX, relY, width);
    },
    true
  );
}

function createPlacedComment(
  pageIndex: number,
  x: number,
  y: number,
  width = 0.36,
  initialText = '',
  style: SignCommentStyle = lastCommentStyle
): PlacedComment {
  const item: PlacedComment = {
    id: nextCommentId++,
    pageIndex,
    x: Math.min(Math.max(0, x), 1 - width),
    y: Math.min(Math.max(0, y), 0.94),
    width,
    height: 0.06,
    text: initialText,
    ...style,
    element: null,
    editor: null,
  };
  placedComments.push(item);
  showPlacedComment(item);
  selectPlacedComment(item);
  setTimeout(() => item.editor?.focus(), 0);
  return item;
}

function applyCommentVisuals(item: PlacedComment, page: HTMLElement): void {
  if (!item.element || !item.editor) return;
  const scale = commentScaleForPage(item.pageIndex, page);
  const padPx = Math.max(0, item.padding * scale);
  const borderPx =
    item.borderStyle === 'none'
      ? 0
      : Math.max(1, item.borderWidth * scale);

  item.element.style.left = `${item.x * 100}%`;
  item.element.style.top = `${item.y * 100}%`;
  item.element.style.width = `${item.width * 100}%`;
  item.element.style.backgroundColor =
    item.bgOpacity > 0
      ? hexToRgba(item.bgColor, item.bgOpacity)
      : 'transparent';
  item.element.style.border =
    item.borderStyle === 'none'
      ? 'none'
      : `${borderPx.toFixed(1)}px ${item.borderStyle} ${item.borderColor}`;

  Object.assign(item.editor.style, {
    padding: `${padPx.toFixed(1)}px`,
    fontFamily: cssFontFamily(item.fontFamily),
    fontSize: `${(item.fontSize * scale).toFixed(2)}px`,
    fontWeight: item.bold ? '700' : '400',
    fontStyle: item.italic ? 'italic' : 'normal',
    textDecoration: item.underline ? 'underline' : 'none',
    textAlign: item.align,
    color: item.color,
    lineHeight: String(item.lineHeight),
    letterSpacing: `${(item.letterSpacing * scale).toFixed(2)}px`,
  });

  if (page.clientHeight > 0 && item.element.offsetHeight > 0) {
    item.height = item.element.offsetHeight / page.clientHeight;
  }
}

function showPlacedComment(item: PlacedComment): void {
  const parts = viewerParts();
  if (!parts) return;
  const page = pageElement(parts.doc, item.pageIndex);
  if (!page) return;
  let layer = page.querySelector<HTMLElement>(':scope > .cit-sign-layer');
  if (!layer) {
    layer = parts.doc.createElement('div');
    layer.className = 'cit-sign-layer';
    page.append(layer);
  }
  if (!item.element) {
    const built = buildPlacedComment(parts.doc, item);
    item.element = built.box;
    item.editor = built.editor;
  }
  if (item.element.parentElement !== layer) layer.append(item.element);
  applyCommentVisuals(item, page);
}

function buildPlacedComment(
  doc: Document,
  item: PlacedComment
): { box: HTMLElement; editor: HTMLElement } {
  const box = doc.createElement('div');
  box.className = 'cit-comment-box';

  const drag = doc.createElement('div');
  drag.className = 'cit-comment-drag';
  drag.textContent = '⋮⋮ Di chuyển';

  const editor = doc.createElement('div');
  editor.className = 'cit-comment-editor';
  editor.contentEditable = 'true';
  editor.spellcheck = false;
  editor.setAttribute('spellcheck', 'false');
  editor.setAttribute('autocorrect', 'off');
  editor.setAttribute('autocapitalize', 'off');
  editor.setAttribute('role', 'textbox');
  editor.setAttribute('aria-multiline', 'true');
  editor.setAttribute('data-placeholder', 'Nhập ý kiến / văn bản…');
  editor.textContent = item.text;

  const resizeE = doc.createElement('span');
  resizeE.className = 'cit-comment-resize-e';
  resizeE.title = 'Kéo chỉnh chiều rộng';

  const resizeSE = doc.createElement('span');
  resizeSE.className = 'cit-comment-resize-se';
  resizeSE.title = 'Kéo chỉnh kích thước';

  const remove = doc.createElement('button');
  remove.type = 'button';
  remove.className = 'cit-comment-delete';
  remove.textContent = '×';
  remove.title = 'Xóa ý kiến';
  remove.addEventListener('click', (e) => {
    e.stopPropagation();
    removePlacedComment(item);
  });

  box.append(drag, editor, resizeE, resizeSE, remove);

  editor.addEventListener('focus', () => selectPlacedComment(item));
  editor.addEventListener('input', () => {
    item.text = editor.innerText.replace(/\r\n/g, '\n');
    const page = box.closest<HTMLElement>('.page');
    if (page && page.clientHeight > 0) {
      item.height = box.offsetHeight / page.clientHeight;
    }
  });
  editor.addEventListener('paste', (e) => {
    e.preventDefault();
    const plain = e.clipboardData?.getData('text/plain') ?? '';
    doc.execCommand('insertText', false, plain);
  });
  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      editor.blur();
      return;
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'b' || k === 'i' || k === 'u') {
      e.preventDefault();
      if (k === 'b') updateSelectedComment({ bold: !item.bold });
      else if (k === 'i') updateSelectedComment({ italic: !item.italic });
      else updateSelectedComment({ underline: !item.underline });
    }
  });

  box.addEventListener('pointerdown', (event) => {
    selectPlacedComment(item);
    if (event.target === remove) return;
    const isDrag = event.target === drag;
    const isResizeE = event.target === resizeE;
    const isResizeSE = event.target === resizeSE;
    if (!isDrag && !isResizeE && !isResizeSE) return;

    event.preventDefault();
    event.stopPropagation();
    const page = box.closest<HTMLElement>('.page');
    if (!page) return;
    const start = { x: event.clientX, y: event.clientY };
    const from = { x: item.x, y: item.y, width: item.width, fontSize: item.fontSize };
    const pageW = Math.max(1, page.clientWidth);
    const pageH = Math.max(1, page.clientHeight);
    box.setPointerCapture(event.pointerId);

    const move = (e: PointerEvent) => {
      const dx = (e.clientX - start.x) / pageW;
      const dy = (e.clientY - start.y) / pageH;
      if (isResizeE || isResizeSE) {
        item.width = Math.min(1 - item.x, Math.max(0.08, from.width + dx));
        if (isResizeSE && Math.abs(dy) > 0.005) {
          const factor = Math.max(0.5, 1 + dy * 2.5);
          item.fontSize = Math.min(
            72,
            Math.max(8, Math.round(from.fontSize * factor))
          );
          syncCommentFormatBar();
        }
      } else {
        item.x = Math.min(1 - item.width, Math.max(0, from.x + dx));
        item.y = Math.min(1 - item.height, Math.max(0, from.y + dy));
      }
      applyCommentVisuals(item, page);
    };
    const end = () => {
      box.removeEventListener('pointermove', move);
      box.removeEventListener('pointerup', end);
      box.removeEventListener('pointercancel', end);
    };
    box.addEventListener('pointermove', move);
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);
  });

  return { box, editor };
}

function selectPlacedComment(item: PlacedComment | null): void {
  if (item) selectPlacedImage(null);
  selectedComment = item;
  for (const other of placedComments) {
    other.element?.classList.toggle('selected', other === item);
  }
  updateCommentFormatBar();
}

function removePlacedComment(item: PlacedComment): void {
  item.element?.remove();
  const idx = placedComments.indexOf(item);
  if (idx >= 0) placedComments.splice(idx, 1);
  if (selectedComment === item) selectedComment = null;
  updateCommentFormatBar();
}

function updateSelectedComment(patch: Partial<SignCommentStyle>): void {
  lastCommentStyle = { ...lastCommentStyle, ...patch };
  if (!selectedComment) return;
  Object.assign(selectedComment, patch);
  const page = selectedComment.element?.closest<HTMLElement>('.page');
  if (page) applyCommentVisuals(selectedComment, page);
  syncCommentFormatBar();
}

function updateCommentFormatBar(): void {
  const bar = document.getElementById('comment-format-bar');
  const hint = document.getElementById('comment-place-hint');
  const controls = document.getElementById('comment-controls-wrap');
  if (!bar || !hint || !controls) return;

  const showHint = placingComment;
  const showControls = !placingComment && selectedComment !== null;
  bar.classList.toggle('hidden', !showHint && !showControls);
  hint.classList.toggle('hidden', !showHint);
  controls.classList.toggle('hidden', !showControls);
  if (showControls) syncCommentFormatBar();
}

function syncCommentFormatBar(): void {
  const s = selectedComment;
  if (!s) return;

  const setVal = (id: string, val: string) => {
    const el = document.getElementById(id) as
      | HTMLInputElement
      | HTMLSelectElement
      | null;
    if (el) el.value = val;
  };
  const setPressed = (id: string, on: boolean) => {
    document.getElementById(id)?.setAttribute('aria-pressed', String(on));
  };

  setVal('cmt-font', s.fontFamily);
  setVal('cmt-size', String(s.fontSize));
  setPressed('cmt-bold', s.bold);
  setPressed('cmt-italic', s.italic);
  setPressed('cmt-underline', s.underline);

  document.querySelectorAll<HTMLElement>('[data-align]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.align === s.align));
  });

  setVal('cmt-color', s.color);
  document.querySelectorAll<HTMLElement>('.cmt-swatch').forEach((sw) => {
    sw.classList.toggle(
      'active',
      sw.dataset.color?.toLowerCase() === s.color.toLowerCase()
    );
  });

  setVal('cmt-line-height', String(s.lineHeight));
  setVal('cmt-letter-spacing', String(s.letterSpacing));
  setVal('cmt-padding', String(s.padding));
  setVal('cmt-bg-opacity', String(s.bgOpacity));
  setVal('cmt-bg-color', s.bgColor);
  setVal('cmt-border-style', s.borderStyle);
  setVal('cmt-border-width', String(s.borderWidth));
  setVal('cmt-border-color', s.borderColor);

  document.querySelectorAll<HTMLElement>('.cmt-preset-btn').forEach((btn) => {
    const preset = btn.dataset.preset;
    let active = false;
    if (preset === 'plain') {
      active = s.bgOpacity === 0 && s.borderStyle === 'none';
    } else if (preset === 'blueBox') {
      active =
        s.borderStyle === 'solid' &&
        s.borderColor.toLowerCase() === '#1d4ed8';
    } else if (preset === 'redApproval') {
      active =
        s.borderStyle === 'solid' &&
        s.borderColor.toLowerCase() === '#dc2626';
    }
    btn.classList.toggle('active', active);
  });
}

function initCommentFormatBar(): void {
  document.getElementById('cmt-place-center')?.addEventListener('click', () => {
    const pageIndex = Math.max(
      0,
      (viewerParts()?.win.PDFViewerApplication?.page ?? 1) - 1
    );
    setCommentPlacementMode(false);
    createPlacedComment(pageIndex, 0.31, 0.42, 0.38);
  });

  document.getElementById('cmt-place-cancel')?.addEventListener('click', () => {
    setCommentPlacementMode(false);
  });

  document.querySelectorAll<HTMLElement>('.cmt-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.preset;
      if (key && COMMENT_PRESETS[key]) {
        updateSelectedComment(COMMENT_PRESETS[key]);
      }
    });
  });

  document.getElementById('cmt-font')?.addEventListener('change', (e) => {
    updateSelectedComment({
      fontFamily: (e.target as HTMLSelectElement).value as CommentFontFamily,
    });
  });

  const sizeInput = document.getElementById('cmt-size') as HTMLInputElement | null;
  sizeInput?.addEventListener('change', () => {
    const n = Math.min(72, Math.max(8, Number(sizeInput.value) || 13));
    updateSelectedComment({ fontSize: n });
  });
  document.getElementById('cmt-size-dec')?.addEventListener('click', () => {
    const cur = selectedComment?.fontSize ?? lastCommentStyle.fontSize;
    updateSelectedComment({ fontSize: Math.max(8, cur - 1) });
  });
  document.getElementById('cmt-size-inc')?.addEventListener('click', () => {
    const cur = selectedComment?.fontSize ?? lastCommentStyle.fontSize;
    updateSelectedComment({ fontSize: Math.min(72, cur + 1) });
  });

  document.getElementById('cmt-bold')?.addEventListener('click', () => {
    const cur = selectedComment?.bold ?? lastCommentStyle.bold;
    updateSelectedComment({ bold: !cur });
  });
  document.getElementById('cmt-italic')?.addEventListener('click', () => {
    const cur = selectedComment?.italic ?? lastCommentStyle.italic;
    updateSelectedComment({ italic: !cur });
  });
  document.getElementById('cmt-underline')?.addEventListener('click', () => {
    const cur = selectedComment?.underline ?? lastCommentStyle.underline;
    updateSelectedComment({ underline: !cur });
  });

  document.querySelectorAll<HTMLElement>('[data-align]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const align = btn.dataset.align as CommentAlign | undefined;
      if (align) updateSelectedComment({ align });
    });
  });

  document.querySelectorAll<HTMLElement>('.cmt-swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      const color = btn.dataset.color;
      if (color) updateSelectedComment({ color });
    });
  });

  const bindVal = (
    id: string,
    event: 'input' | 'change',
    apply: (val: string) => void
  ) => {
    const el = document.getElementById(id) as
      | HTMLInputElement
      | HTMLSelectElement
      | null;
    el?.addEventListener(event, () => apply(el.value));
  };

  bindVal('cmt-color', 'input', (color) => updateSelectedComment({ color }));
  bindVal('cmt-line-height', 'change', (v) =>
    updateSelectedComment({ lineHeight: Number(v) || 1.35 })
  );
  bindVal('cmt-letter-spacing', 'change', (v) =>
    updateSelectedComment({ letterSpacing: Number(v) || 0 })
  );
  bindVal('cmt-padding', 'change', (v) =>
    updateSelectedComment({ padding: Number(v) || 0 })
  );
  bindVal('cmt-bg-opacity', 'change', (v) =>
    updateSelectedComment({ bgOpacity: Number(v) || 0 })
  );
  bindVal('cmt-bg-color', 'input', (bgColor) =>
    updateSelectedComment({
      bgColor,
      bgOpacity:
        (selectedComment?.bgOpacity ?? 0) === 0
          ? 0.92
          : (selectedComment?.bgOpacity ?? 0.92),
    })
  );
  bindVal('cmt-border-style', 'change', (v) =>
    updateSelectedComment({ borderStyle: v as CommentBorderStyle })
  );
  bindVal('cmt-border-width', 'change', (v) =>
    updateSelectedComment({ borderWidth: Number(v) || 1.5 })
  );
  bindVal('cmt-border-color', 'input', (borderColor) =>
    updateSelectedComment({
      borderColor,
      borderStyle:
        selectedComment?.borderStyle === 'none'
          ? 'solid'
          : (selectedComment?.borderStyle ?? 'solid'),
    })
  );

  document.getElementById('cmt-duplicate')?.addEventListener('click', () => {
    if (!selectedComment) return;
    const src = selectedComment;
    createPlacedComment(
      src.pageIndex,
      Math.min(1 - src.width, src.x + 0.03),
      Math.min(0.9, src.y + 0.03),
      src.width,
      src.text,
      {
        fontFamily: src.fontFamily,
        fontSize: src.fontSize,
        bold: src.bold,
        italic: src.italic,
        underline: src.underline,
        align: src.align,
        color: src.color,
        lineHeight: src.lineHeight,
        letterSpacing: src.letterSpacing,
        padding: src.padding,
        bgColor: src.bgColor,
        bgOpacity: src.bgOpacity,
        borderStyle: src.borderStyle,
        borderWidth: src.borderWidth,
        borderColor: src.borderColor,
      }
    );
  });

  document.getElementById('cmt-delete')?.addEventListener('click', () => {
    if (selectedComment) removePlacedComment(selectedComment);
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializePage);
} else {
  initializePage();
}
