import { showLoader, hideLoader, showAlert } from '../ui.js';
import { downloadFile, formatBytes } from '../utils/helpers.js';
import { createIcons, icons } from 'lucide';
import { loadPyMuPDFMainThread } from '../utils/pymupdf-loader.js';
import { loadPdfWithPasswordPrompt } from '../utils/password-prompt.js';
import {
  extractTablesFromPdf,
  buildCsvBlob,
  type TableDetectionStrategy,
} from '../utils/pdf-tables.js';

let file: File | null = null;

const isPdfFile = (f: File) =>
  f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf');

const updateUI = () => {
  const fileDisplayArea = document.getElementById('file-display-area');
  const optionsPanel = document.getElementById('options-panel');

  if (!fileDisplayArea || !optionsPanel) return;

  fileDisplayArea.innerHTML = '';

  if (file) {
    optionsPanel.classList.remove('hidden');

    const fileDiv = document.createElement('div');
    fileDiv.className =
      'flex items-center justify-between bg-gray-700 p-3 rounded-lg text-sm';

    const infoContainer = document.createElement('div');
    infoContainer.className = 'flex flex-col overflow-hidden';

    const nameSpan = document.createElement('div');
    nameSpan.className = 'truncate font-medium text-gray-200 text-sm mb-1';
    nameSpan.textContent = file.name;

    const metaSpan = document.createElement('div');
    metaSpan.className = 'text-xs text-gray-400';
    metaSpan.textContent = formatBytes(file.size);

    infoContainer.append(nameSpan, metaSpan);

    const removeBtn = document.createElement('button');
    removeBtn.className = 'ml-4 text-red-400 hover:text-red-300 flex-shrink-0';
    removeBtn.innerHTML = '<i data-lucide="trash-2" class="w-4 h-4"></i>';
    removeBtn.onclick = resetState;

    fileDiv.append(infoContainer, removeBtn);
    fileDisplayArea.appendChild(fileDiv);

    createIcons({ icons });
  } else {
    optionsPanel.classList.add('hidden');
  }
};

const resetState = () => {
  file = null;
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  if (fileInput) fileInput.value = '';
  updateUI();
};

async function convert() {
  if (!file) {
    showAlert('Chưa chọn tệp', 'Vui lòng tải lên tệp PDF trước.');
    return;
  }

  const strategy =
    ((document.getElementById('table-strategy') as HTMLSelectElement | null)
      ?.value as TableDetectionStrategy) || 'auto';
  const ocrScannedPages =
    (document.getElementById('ocr-scanned') as HTMLInputElement | null)
      ?.checked ?? true;

  showLoader('Đang tải bộ trích xuất bảng...');

  try {
    const pymupdf = await loadPyMuPDFMainThread();

    hideLoader();
    const pwResult = await loadPdfWithPasswordPrompt(file);
    if (!pwResult) return;
    pwResult.pdf.destroy();
    file = pwResult.file;

    const baseName = file.name.replace(/\.pdf$/i, '');
    const tables = await extractTablesFromPdf(pymupdf, file, {
      strategy,
      ocrScannedPages,
      onProgress: (msg) => showLoader(msg),
    });

    if (tables.length === 0) {
      hideLoader();
      showAlert(
        'Không tìm thấy bảng',
        'Không phát hiện dữ liệu dạng bảng trong tệp PDF này.'
      );
      return;
    }

    const blob = buildCsvBlob(tables);
    downloadFile(blob, `${baseName}.csv`);
    hideLoader();
    showAlert(
      'Hoàn tất',
      `Đã trích xuất ${tables.length} bảng sang CSV (UTF-8)!`,
      'success',
      resetState
    );
  } catch (e) {
    console.error(e);
    const message = e instanceof Error ? e.message : String(e);
    showAlert('Lỗi', `Không chuyển được PDF sang CSV. ${message}`);
  } finally {
    hideLoader();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  const dropZone = document.getElementById('drop-zone');
  const processBtn = document.getElementById('process-btn');
  const backBtn = document.getElementById('back-to-tools');

  if (backBtn) {
    backBtn.addEventListener('click', () => {
      window.location.href = import.meta.env.BASE_URL;
    });
  }

  const handleFileSelect = (newFiles: FileList | null) => {
    if (!newFiles || newFiles.length === 0) return;
    const validFile = Array.from(newFiles).find(isPdfFile);

    if (!validFile) {
      showAlert('Tệp không hợp lệ', 'Vui lòng tải lên tệp PDF (.pdf).');
      return;
    }

    file = validFile;
    updateUI();
  };

  if (fileInput && dropZone) {
    fileInput.addEventListener('change', (e) => {
      handleFileSelect((e.target as HTMLInputElement).files);
    });

    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('bg-gray-700');
    });

    dropZone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dropZone.classList.remove('bg-gray-700');
    });

    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('bg-gray-700');
      handleFileSelect(e.dataTransfer?.files ?? null);
    });

    fileInput.addEventListener('click', () => {
      fileInput.value = '';
    });
  }

  if (processBtn) {
    processBtn.addEventListener('click', convert);
  }
});
