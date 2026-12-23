import { createIcons, icons } from 'lucide';
import { showAlert, showLoader, hideLoader } from '../ui.js';
import {
  downloadFile,
  formatBytes,
  readFileAsArrayBuffer,
} from '../utils/helpers.js';
import { loadPyMuPDF } from '../utils/pymupdf-loader.js';
import type { PyMuPDFInstance } from '@/types';
import { batchDecryptIfNeeded } from '../utils/password-prompt.js';
import { deduplicateFileName } from '../utils/deduplicate-filename.js';
import { analyzePdfTextPages } from '../utils/pdf-to-docx.js';
import {
  decodeMuPdfSpacePlaceholders,
  repairPdfVietnameseFonts,
} from '../utils/pdf-vietnamese-repair.js';
import { performOcr } from '../utils/ocr.js';
import { resolveConfiguredTesseractAvailableLanguages } from '../utils/tesseract-language-availability.js';

let files: File[] = [];
let pymupdf: PyMuPDFInstance | null = null;

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializePage);
} else {
  initializePage();
}

function initializePage() {
  createIcons({ icons });

  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  const dropZone = document.getElementById('drop-zone');
  const addMoreBtn = document.getElementById('add-more-btn');
  const clearFilesBtn = document.getElementById('clear-files-btn');
  const processBtn = document.getElementById(
    'process-btn'
  ) as HTMLButtonElement;

  if (fileInput) {
    fileInput.addEventListener('change', handleFileUpload);
  }

  if (dropZone) {
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('bg-gray-600');
    });

    dropZone.addEventListener('dragleave', () => {
      dropZone.classList.remove('bg-gray-600');
    });

    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('bg-gray-600');
      const droppedFiles = e.dataTransfer?.files;
      if (droppedFiles && droppedFiles.length > 0) {
        handleFiles(droppedFiles);
      }
    });

    fileInput?.addEventListener('click', () => {
      if (fileInput) fileInput.value = '';
    });
  }

  if (addMoreBtn) {
    addMoreBtn.addEventListener('click', () => {
      fileInput?.click();
    });
  }

  if (clearFilesBtn) {
    clearFilesBtn.addEventListener('click', () => {
      files = [];
      updateUI();
    });
  }

  if (processBtn) {
    processBtn.addEventListener('click', extractText);
  }

  document.getElementById('back-to-tools')?.addEventListener('click', () => {
    window.location.href = import.meta.env.BASE_URL;
  });
}

function handleFileUpload(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.files && input.files.length > 0) {
    handleFiles(input.files);
  }
}

function handleFiles(newFiles: FileList) {
  const validFiles = Array.from(newFiles).filter(
    (file) =>
      file.type === 'application/pdf' ||
      file.name.toLowerCase().endsWith('.pdf')
  );

  if (validFiles.length < newFiles.length) {
    showAlert(
      'Invalid Files',
      'Some files were skipped. Only PDF files are allowed.'
    );
  }

  if (validFiles.length > 0) {
    files = [...files, ...validFiles];
    updateUI();
  }
}

const resetState = () => {
  files = [];
  updateUI();
};

function updateUI() {
  const fileDisplayArea = document.getElementById('file-display-area');
  const fileControls = document.getElementById('file-controls');
  const extractOptions = document.getElementById('extract-options');

  if (!fileDisplayArea || !fileControls || !extractOptions) return;

  fileDisplayArea.innerHTML = '';

  if (files.length > 0) {
    fileControls.classList.remove('hidden');
    extractOptions.classList.remove('hidden');

    files.forEach((file, index) => {
      const fileDiv = document.createElement('div');
      fileDiv.className =
        'flex items-center justify-between bg-gray-700 p-3 rounded-lg text-sm';

      const infoContainer = document.createElement('div');
      infoContainer.className = 'flex items-center gap-2 overflow-hidden';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'truncate font-medium text-gray-200';
      nameSpan.textContent = file.name;

      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'flex-shrink-0 text-gray-400 text-xs';
      sizeSpan.textContent = `(${formatBytes(file.size)})`;

      infoContainer.append(nameSpan, sizeSpan);

      const removeBtn = document.createElement('button');
      removeBtn.className =
        'ml-4 text-red-400 hover:text-red-300 flex-shrink-0';
      removeBtn.innerHTML = '<i data-lucide="trash-2" class="w-4 h-4"></i>';
      removeBtn.onclick = () => {
        files = files.filter((_, i) => i !== index);
        updateUI();
      };

      fileDiv.append(infoContainer, removeBtn);
      fileDisplayArea.appendChild(fileDiv);
    });
    createIcons({ icons });
  } else {
    fileControls.classList.add('hidden');
    extractOptions.classList.add('hidden');
  }
}

async function ensurePyMuPDF(): Promise<PyMuPDFInstance> {
  if (!pymupdf) {
    pymupdf = (await loadPyMuPDF()) as PyMuPDFInstance;
  }
  return pymupdf;
}

function ocrLanguages(): string {
  const available = resolveConfiguredTesseractAvailableLanguages();
  if (!available || available.includes('vie')) return 'vie';
  return available[0] || 'eng';
}

async function extractTextWithScanFallback(
  mupdf: PyMuPDFInstance,
  file: File,
  onProgress: (msg: string) => void
): Promise<string> {
  const rawBuffer = (await readFileAsArrayBuffer(file)) as ArrayBuffer;
  const rawBytes = new Uint8Array(rawBuffer);
  const repaired = await repairPdfVietnameseFonts(rawBytes, {
    encodeMuPdfSpaces: true,
  });
  const workingBytes = repaired.bytes;
  const workingBuffer: ArrayBuffer = new Uint8Array(workingBytes).buffer;
  const workingFile =
    workingBytes !== rawBytes
      ? new File([workingBytes as BlobPart], file.name, {
          type: 'application/pdf',
        })
      : file;
  const decodeText = (s: string): string =>
    (repaired.remappedSpaces ? decodeMuPdfSpacePlaceholders(s) : s).normalize(
      'NFC'
    );

  const analysis = await analyzePdfTextPages(workingBuffer, {
    decodePlaceholders: repaired.remappedSpaces,
  });

  if (analysis.scanPages.length === 0) {
    return decodeText(await mupdf.pdfToText(workingFile));
  }

  onProgress(
    `Phát hiện ${analysis.scanPages.length}/${analysis.totalPages} trang ảnh/scan: đang nhận dạng chữ (OCR)...`
  );
  const ocrResult = await performOcr(rawBytes.slice(), {
    language: ocrLanguages(),
    resolution: 3.0,
    binarize: false,
    whitelist: '',
    textOnly: true,
    pageNumbers: analysis.scanPages,
    onProgress: (status) => {
      const m = /^Processing page (\d+) of (\d+)/.exec(status);
      if (m) onProgress(`Đang nhận dạng chữ trang ${m[1]}/${m[2]}...`);
    },
  });

  if (analysis.textPages.length === 0) {
    return ocrResult.fullText.trim();
  }

  const doc = await mupdf.open(workingFile);
  try {
    const scanOrder = new Map<number, number>();
    analysis.scanPages.forEach((p, idx) => scanOrder.set(p, idx));
    const pageTexts: string[] = [];
    for (let p = 1; p <= analysis.totalPages; p++) {
      const ocrIdx = scanOrder.get(p);
      if (ocrIdx !== undefined) {
        const txt = (ocrResult.pageTexts[ocrIdx] ?? '').trim();
        if (txt) pageTexts.push(txt);
      } else {
        const txt = decodeText(
          String(doc.getPage(p - 1).getText('text') ?? '')
        ).trim();
        if (txt) pageTexts.push(txt);
      }
    }
    return pageTexts.join('\n\n');
  } finally {
    doc.close();
  }
}

async function extractText() {
  if (files.length === 0) {
    showAlert('Chưa chọn tệp', 'Vui lòng chọn ít nhất một tệp PDF.');
    return;
  }

  showLoader('Đang tải bộ xử lý...');

  try {
    const mupdf = await ensurePyMuPDF();

    hideLoader();
    const decrypted = await batchDecryptIfNeeded(files);
    if (!decrypted || decrypted.length === 0) return;
    files = decrypted;
    showLoader('Đang trích xuất văn bản...');

    if (files.length === 1) {
      const file = files[0];
      showLoader(`Đang trích xuất văn bản từ ${file.name}...`);

      const fullText = await extractTextWithScanFallback(
        mupdf,
        file,
        (msg) => showLoader(msg)
      );

      const baseName = file.name.replace(/\.pdf$/i, '');
      const textBlob = new Blob(['\uFEFF' + fullText], {
        type: 'text/plain;charset=utf-8',
      });
      downloadFile(textBlob, `${baseName}.txt`);

      hideLoader();
      showAlert('Hoàn tất', 'Đã trích xuất văn bản thành công!', 'success', () => {
        resetState();
      });
    } else {
      showLoader('Đang trích xuất văn bản từ nhiều tệp...');

      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      const usedNames = new Set<string>();

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        showLoader(
          `Đang trích xuất tệp ${i + 1}/${files.length}: ${file.name}...`
        );

        const fullText = await extractTextWithScanFallback(
          mupdf,
          file,
          (msg) => showLoader(`(${i + 1}/${files.length}) ${msg}`)
        );

        const baseName = file.name.replace(/\.pdf$/i, '');
        const zipEntryName = deduplicateFileName(`${baseName}.txt`, usedNames);
        zip.file(zipEntryName, '\uFEFF' + fullText);
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      downloadFile(zipBlob, 'pdf-to-text.zip');

      hideLoader();
      showAlert(
        'Hoàn tất',
        `Đã trích xuất văn bản từ ${files.length} tệp PDF!`,
        'success',
        () => {
          resetState();
        }
      );
    }
  } catch (e: unknown) {
    console.error('[PDFToText]', e);
    hideLoader();
    showAlert(
      'Lỗi trích xuất',
      e instanceof Error ? e.message : 'Không trích xuất được văn bản từ PDF.'
    );
  }
}
