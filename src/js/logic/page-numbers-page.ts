import { createIcons, icons } from 'lucide';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { showAlert, showLoader, hideLoader } from '../ui.js';
import { downloadFile, hexToRgb, formatBytes } from '../utils/helpers.js';
import { PDFDocument as PDFLibDocument } from 'pdf-lib';
import { loadPdfWithPasswordPrompt } from '../utils/password-prompt.js';
import {
  addPageNumbers as addPageNumbersToPdf,
  computePageNumberLabel,
  computePageNumberPosition,
  type PageNumberPosition,
  type PageNumberFormat,
  type PageNumberOptions,
} from '../utils/pdf-operations.js';
import { loadPdfDocument } from '../utils/load-pdf-document.js';

interface PageState {
  file: File | null;
  pdfDoc: PDFLibDocument | null;
  pdfJsDoc: PDFDocumentProxy | null;
  totalPages: number;
  currentPreviewPage: number;
  basePageCanvas: HTMLCanvasElement | null;
  basePageSize: { width: number; height: number } | null;
  renderGeneration: number;
}

const PREVIEW_MAX_WIDTH = 540;
const MM_TO_PT = 72 / 25.4;

function parseFiniteFloat(raw: string | undefined, fallback: number): number {
  const n = Number.parseFloat(raw ?? '');
  return Number.isFinite(n) ? n : fallback;
}

function syncPositionControlsVisibility(): void {
  const pos = (document.getElementById('position') as HTMLSelectElement | null)
    ?.value;
  const isCustom = pos === 'custom';
  document
    .getElementById('custom-position-controls')
    ?.classList.toggle('hidden', !isCustom);
  document
    .getElementById('preset-offset-controls')
    ?.classList.toggle('hidden', isCustom);
}

function syncColorHexLabel(): void {
  const colorInput = document.getElementById(
    'text-color'
  ) as HTMLInputElement | null;
  const hexSpan = document.getElementById('text-color-hex');
  if (colorInput && hexSpan) {
    hexSpan.textContent = (colorInput.value || '#000000').toUpperCase();
  }
}

const pageState: PageState = {
  file: null,
  pdfDoc: null,
  pdfJsDoc: null,
  totalPages: 0,
  currentPreviewPage: 1,
  basePageCanvas: null,
  basePageSize: null,
  renderGeneration: 0,
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializePage);
} else {
  initializePage();
}

function initializePage() {
  createIcons({ icons });

  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  const dropZone = document.getElementById('drop-zone');
  const backBtn = document.getElementById('back-to-tools');
  const processBtn = document.getElementById('process-btn');
  const prevBtn = document.getElementById(
    'preview-prev-page'
  ) as HTMLButtonElement | null;
  const nextBtn = document.getElementById(
    'preview-next-page'
  ) as HTMLButtonElement | null;
  const pageInput = document.getElementById(
    'preview-page-input'
  ) as HTMLInputElement | null;

  if (fileInput) {
    fileInput.addEventListener('change', handleFileUpload);
    fileInput.addEventListener('click', () => {
      fileInput.value = '';
    });
  }

  if (dropZone) {
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('border-indigo-500');
    });

    dropZone.addEventListener('dragleave', () => {
      dropZone.classList.remove('border-indigo-500');
    });

    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('border-indigo-500');
      if (e.dataTransfer?.files.length) {
        handleFiles(e.dataTransfer.files);
      }
    });
  }

  const previewSection = document.getElementById('page-numbers-preview');
  if (previewSection) {
    previewSection.addEventListener('dragover', (e) => {
      e.preventDefault();
    });
    previewSection.addEventListener('drop', (e) => {
      e.preventDefault();
      if (e.dataTransfer?.files.length) {
        handleFiles(e.dataTransfer.files);
      }
    });
  }

  if (backBtn) {
    backBtn.addEventListener('click', () => {
      window.location.href = import.meta.env.BASE_URL;
    });
  }

  if (processBtn) {
    processBtn.addEventListener('click', addPageNumbers);
  }

  prevBtn?.addEventListener('click', () => {
    if (pageState.currentPreviewPage > 1) {
      void renderPreviewPage(pageState.currentPreviewPage - 1);
    }
  });

  nextBtn?.addEventListener('click', () => {
    if (pageState.currentPreviewPage < pageState.totalPages) {
      void renderPreviewPage(pageState.currentPreviewPage + 1);
    }
  });

  pageInput?.addEventListener('change', () => {
    const val = parseInt(pageInput.value, 10);
    if (Number.isFinite(val)) {
      void renderPreviewPage(val);
    }
  });

  const optionIds = [
    'position',
    'number-format',
    'font-size',
    'text-color',
    'start-page',
    'end-page',
    'start-number',
    'offset-x-mm',
    'offset-y-mm',
    'custom-x-pct',
    'custom-y-pct',
  ];
  for (const id of optionIds) {
    const el = document.getElementById(id);
    if (!el) continue;
    const onChange = () => {
      if (id === 'position') syncPositionControlsVisibility();
      if (id === 'text-color') syncColorHexLabel();
      redrawPreviewOverlay();
    };
    el.addEventListener('input', onChange);
    el.addEventListener('change', onChange);
  }

  document.getElementById('reset-offset-btn')?.addEventListener('click', () => {
    const ox = document.getElementById('offset-x-mm') as HTMLInputElement | null;
    const oy = document.getElementById('offset-y-mm') as HTMLInputElement | null;
    if (ox) ox.value = '0';
    if (oy) oy.value = '0';
    redrawPreviewOverlay();
  });

  document
    .getElementById('reset-custom-pos-btn')
    ?.addEventListener('click', () => {
      const cx = document.getElementById('custom-x-pct') as HTMLInputElement | null;
      const cy = document.getElementById('custom-y-pct') as HTMLInputElement | null;
      if (cx) cx.value = '50';
      if (cy) cy.value = '95';
      redrawPreviewOverlay();
    });

  // Allow clicking/dragging directly on the preview canvas to set custom X/Y position.
  const previewCanvas = document.getElementById(
    'preview-pdf-canvas'
  ) as HTMLCanvasElement | null;
  if (previewCanvas) {
    let dragging = false;
    const applyPointer = (e: PointerEvent) => {
      const rect = previewCanvas.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return;
      const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const ny = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
      const posSelect = document.getElementById(
        'position'
      ) as HTMLSelectElement | null;
      const cxInput = document.getElementById(
        'custom-x-pct'
      ) as HTMLInputElement | null;
      const cyInput = document.getElementById(
        'custom-y-pct'
      ) as HTMLInputElement | null;
      if (posSelect) posSelect.value = 'custom';
      if (cxInput) cxInput.value = (nx * 100).toFixed(1);
      if (cyInput) cyInput.value = (ny * 100).toFixed(1);
      syncPositionControlsVisibility();
      redrawPreviewOverlay();
    };
    previewCanvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !pageState.basePageCanvas) return;
      dragging = true;
      previewCanvas.setPointerCapture?.(e.pointerId);
      applyPointer(e);
    });
    previewCanvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      applyPointer(e);
    });
    const endDrag = () => {
      dragging = false;
    };
    previewCanvas.addEventListener('pointerup', endDrag);
    previewCanvas.addEventListener('pointercancel', endDrag);
  }
  syncPositionControlsVisibility();
  syncColorHexLabel();
}

function getCurrentOptions(): PageNumberOptions & { colorHex: string } {
  const position =
    ((document.getElementById('position') as HTMLSelectElement | null)?.value as
      | PageNumberPosition
      | undefined) || 'bottom-center';
  const fontSize =
    parseInt(
      (document.getElementById('font-size') as HTMLInputElement | null)?.value ||
        '12',
      10
    ) || 12;
  const formatVal = (
    document.getElementById('number-format') as HTMLSelectElement | null
  )?.value;
  const format: PageNumberFormat =
    formatVal === 'page_x_of_y' ? 'page_x_of_y' : 'simple';
  const colorHex =
    (document.getElementById('text-color') as HTMLInputElement | null)?.value ||
    '#000000';
  const startPage = Math.max(
    1,
    parseInt(
      (document.getElementById('start-page') as HTMLInputElement | null)
        ?.value || '1',
      10
    ) || 1
  );
  const rawEnd = parseInt(
    (document.getElementById('end-page') as HTMLInputElement | null)?.value ||
      String(pageState.totalPages || 1),
    10
  );
  const endPage =
    Number.isFinite(rawEnd) && rawEnd > 0
      ? Math.max(startPage, rawEnd)
      : Math.max(startPage, pageState.totalPages || 1);
  const rawStartNum = parseInt(
    (document.getElementById('start-number') as HTMLInputElement | null)
      ?.value ?? '1',
    10
  );
  const startNumber = Number.isFinite(rawStartNum)
    ? Math.max(0, rawStartNum)
    : 1;

  const customX = Math.min(
    1,
    Math.max(
      0,
      parseFiniteFloat(
        (document.getElementById('custom-x-pct') as HTMLInputElement | null)
          ?.value,
        50
      ) / 100
    )
  );
  const customY = Math.min(
    1,
    Math.max(
      0,
      parseFiniteFloat(
        (document.getElementById('custom-y-pct') as HTMLInputElement | null)
          ?.value,
        95
      ) / 100
    )
  );
  const offsetXPt =
    parseFiniteFloat(
      (document.getElementById('offset-x-mm') as HTMLInputElement | null)
        ?.value,
      0
    ) * MM_TO_PT;
  const offsetYPt =
    parseFiniteFloat(
      (document.getElementById('offset-y-mm') as HTMLInputElement | null)
        ?.value,
      0
    ) * MM_TO_PT;

  return {
    position,
    fontSize,
    format,
    color: hexToRgb(colorHex),
    colorHex,
    startPage,
    endPage,
    startNumber,
    customX,
    customY,
    offsetXPt,
    offsetYPt,
  };
}

function handleFileUpload(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.files?.length) {
    handleFiles(input.files);
  }
}

async function handleFiles(files: FileList) {
  const file = files[0];
  if (!file || file.type !== 'application/pdf') {
    showAlert('Invalid File', 'Please upload a valid PDF file.');
    return;
  }

  try {
    const result = await loadPdfWithPasswordPrompt(file);
    if (!result) return;
    showLoader('Loading PDF...');

    void pageState.pdfJsDoc?.destroy();
    pageState.pdfJsDoc = result.pdf;
    pageState.pdfDoc = await loadPdfDocument(result.bytes);
    pageState.file = result.file;
    pageState.totalPages = pageState.pdfDoc.getPageCount();
    pageState.currentPreviewPage = 1;

    const totalStr = String(pageState.totalPages);
    const startPageInput = document.getElementById(
      'start-page'
    ) as HTMLInputElement | null;
    const endPageInput = document.getElementById(
      'end-page'
    ) as HTMLInputElement | null;
    const startNumInput = document.getElementById(
      'start-number'
    ) as HTMLInputElement | null;
    const pageInput = document.getElementById(
      'preview-page-input'
    ) as HTMLInputElement | null;
    const pageTotal = document.getElementById('preview-page-total');

    if (startPageInput) {
      startPageInput.max = totalStr;
      startPageInput.value = '1';
    }
    if (endPageInput) {
      endPageInput.max = totalStr;
      endPageInput.value = totalStr;
    }
    if (startNumInput) {
      startNumInput.value = '1';
    }
    if (pageInput) {
      pageInput.max = totalStr;
      pageInput.value = '1';
    }
    if (pageTotal) {
      pageTotal.textContent = totalStr;
    }

    updateFileDisplay();
    document.getElementById('drop-zone')?.classList.add('hidden');
    document.getElementById('options-panel')?.classList.remove('hidden');
    document.getElementById('page-numbers-preview')?.classList.remove('hidden');
    syncPositionControlsVisibility();
    await renderPreviewPage(1);
  } catch (error) {
    console.error(error);
    showAlert('Error', 'Failed to load PDF file.');
  } finally {
    hideLoader();
  }
}

async function renderPreviewPage(requestedPage: number): Promise<void> {
  const doc = pageState.pdfJsDoc;
  if (!doc || pageState.totalPages < 1) return;

  const pageNum = Math.min(Math.max(1, requestedPage), pageState.totalPages);
  pageState.currentPreviewPage = pageNum;

  const pageInput = document.getElementById(
    'preview-page-input'
  ) as HTMLInputElement | null;
  const prevBtn = document.getElementById(
    'preview-prev-page'
  ) as HTMLButtonElement | null;
  const nextBtn = document.getElementById(
    'preview-next-page'
  ) as HTMLButtonElement | null;

  if (pageInput) pageInput.value = String(pageNum);
  if (prevBtn) prevBtn.disabled = pageNum <= 1;
  if (nextBtn) nextBtn.disabled = pageNum >= pageState.totalPages;

  const gen = ++pageState.renderGeneration;
  try {
    const page = await doc.getPage(pageNum);
    if (gen !== pageState.renderGeneration) return;

    const baseViewport = page.getViewport({ scale: 1 });
    const dpr = window.devicePixelRatio || 1;
    const cssWidth = Math.min(PREVIEW_MAX_WIDTH, Math.max(320, baseViewport.width));
    const scale = (cssWidth / baseViewport.width) * dpr;
    const viewport = page.getViewport({ scale });

    const offscreen = document.createElement('canvas');
    offscreen.width = Math.ceil(viewport.width);
    offscreen.height = Math.ceil(viewport.height);
    const ctx = offscreen.getContext('2d');
    if (!ctx) return;

    await page.render({ canvasContext: ctx, viewport, canvas: offscreen })
      .promise;
    if (gen !== pageState.renderGeneration) return;

    pageState.basePageCanvas = offscreen;
    pageState.basePageSize = {
      width: baseViewport.width,
      height: baseViewport.height,
    };
    redrawPreviewOverlay();
  } catch (e) {
    console.warn('[PageNumbers] Preview render failed:', e);
  }
}

function redrawPreviewOverlay(): void {
  const canvas = document.getElementById(
    'preview-pdf-canvas'
  ) as HTMLCanvasElement | null;
  const base = pageState.basePageCanvas;
  const pageSize = pageState.basePageSize;
  const badge = document.getElementById('preview-number-badge');
  if (!canvas || !base || !pageSize) return;

  canvas.width = base.width;
  canvas.height = base.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(base, 0, 0);

  const opts = getCurrentOptions();
  const label = computePageNumberLabel(
    pageState.currentPreviewPage - 1,
    pageState.totalPages,
    opts
  );

  if (badge) {
    badge.textContent =
      label !== null
        ? `Số trang hiển thị: ${label}`
        : 'Không đánh số trang này';
  }

  if (label === null) return;

  const scaleX = canvas.width / pageSize.width;
  const scaleY = canvas.height / pageSize.height;
  const fontPx = opts.fontSize * scaleY;

  ctx.save();
  ctx.font = `${fontPx}px Helvetica, Arial, sans-serif`;
  ctx.fillStyle = opts.colorHex;
  ctx.textBaseline = 'top';

  const textWidthPt = ctx.measureText(label).width / scaleX;
  const textHeightPt = opts.fontSize;
  const { x, y } = computePageNumberPosition(
    pageSize.width,
    pageSize.height,
    0,
    0,
    textWidthPt,
    textHeightPt,
    opts.position,
    {
      customX: opts.customX,
      customY: opts.customY,
      offsetXPt: opts.offsetXPt,
      offsetYPt: opts.offsetYPt,
    }
  );

  const canvasX = x * scaleX;
  const canvasY = (pageSize.height - y - textHeightPt) * scaleY;

  // Soft highlight pill behind the previewed number so placement is unmistakable.
  const padX = 4 * scaleX;
  const padY = 2 * scaleY;
  ctx.save();
  ctx.fillStyle = 'rgba(59, 130, 246, 0.14)';
  ctx.strokeStyle = 'rgba(37, 99, 235, 0.55)';
  ctx.lineWidth = Math.max(1, scaleX);
  ctx.fillRect(
    canvasX - padX,
    canvasY - padY,
    textWidthPt * scaleX + padX * 2,
    textHeightPt * scaleY + padY * 2
  );
  ctx.strokeRect(
    canvasX - padX,
    canvasY - padY,
    textWidthPt * scaleX + padX * 2,
    textHeightPt * scaleY + padY * 2
  );
  ctx.restore();

  ctx.fillText(label, canvasX, canvasY);
  ctx.restore();
}

function updateFileDisplay() {
  const fileDisplayArea = document.getElementById('file-display-area');
  if (!fileDisplayArea || !pageState.file || !pageState.pdfDoc) return;

  fileDisplayArea.innerHTML = '';
  const fileDiv = document.createElement('div');
  fileDiv.className =
    'flex items-center justify-between bg-gray-700 p-3 rounded-lg';

  const infoContainer = document.createElement('div');
  infoContainer.className = 'flex flex-col flex-1 min-w-0';

  const nameSpan = document.createElement('div');
  nameSpan.className = 'truncate font-medium text-gray-200 text-sm mb-1';
  nameSpan.textContent = pageState.file.name;

  const metaSpan = document.createElement('div');
  metaSpan.className = 'text-xs text-gray-400';
  metaSpan.textContent = `${formatBytes(pageState.file.size)} • ${pageState.pdfDoc.getPageCount()} trang`;

  infoContainer.append(nameSpan, metaSpan);

  const switchBtn = document.createElement('button');
  switchBtn.type = 'button';
  switchBtn.className =
    'ml-3 text-xs font-medium text-indigo-400 hover:underline flex-shrink-0';
  switchBtn.textContent = 'Đổi tệp';
  switchBtn.addEventListener('click', () => {
    const fileInput = document.getElementById(
      'file-input'
    ) as HTMLInputElement | null;
    if (fileInput) {
      fileInput.value = '';
      fileInput.click();
    }
  });

  const removeBtn = document.createElement('button');
  removeBtn.className = 'ml-4 text-red-400 hover:text-red-300 flex-shrink-0';
  removeBtn.innerHTML = '<i data-lucide="trash-2" class="w-4 h-4"></i>';
  removeBtn.onclick = resetState;

  fileDiv.append(infoContainer, switchBtn, removeBtn);
  fileDisplayArea.appendChild(fileDiv);
  createIcons({ icons });
}

function resetState() {
  pageState.renderGeneration++;
  void pageState.pdfJsDoc?.destroy();
  pageState.file = null;
  pageState.pdfDoc = null;
  pageState.pdfJsDoc = null;
  pageState.totalPages = 0;
  pageState.currentPreviewPage = 1;
  pageState.basePageCanvas = null;
  pageState.basePageSize = null;

  const fileDisplayArea = document.getElementById('file-display-area');
  if (fileDisplayArea) fileDisplayArea.innerHTML = '';
  document.getElementById('drop-zone')?.classList.remove('hidden');
  document.getElementById('options-panel')?.classList.add('hidden');
  document.getElementById('page-numbers-preview')?.classList.add('hidden');
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  if (fileInput) fileInput.value = '';
}

async function addPageNumbers() {
  if (!pageState.pdfDoc) {
    showAlert('Error', 'Please upload a PDF file first.');
    return;
  }

  showLoader('Đang đánh số trang...');
  try {
    const opts = getCurrentOptions();
    const pdfBytes = new Uint8Array(await pageState.pdfDoc.save());
    const resultBytes = await addPageNumbersToPdf(pdfBytes, opts);

    downloadFile(
      new Blob([resultBytes as unknown as BlobPart], {
        type: 'application/pdf',
      }),
      pageState.file?.name || 'document.pdf'
    );
    if (!(typeof window !== 'undefined' && 'bentoDesktop' in window)) {
      showAlert('Success', 'Page numbers added successfully!', 'success', () => {
        resetState();
      });
    }
  } catch (e) {
    console.error(e);
    showAlert('Error', 'Could not add page numbers.');
  } finally {
    hideLoader();
  }
}
