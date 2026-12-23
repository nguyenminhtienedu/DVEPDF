import { showLoader, hideLoader, showAlert } from '../ui.js';
import { downloadFile, formatBytes } from '../utils/helpers.js';
import { createIcons, icons } from 'lucide';
import { loadPyMuPDFMainThread } from '../utils/pymupdf-loader.js';
import { batchDecryptIfNeeded } from '../utils/password-prompt.js';
import { deduplicateFileName } from '../utils/deduplicate-filename.js';
import {
  extractTablesFromPdf,
  buildExcelBlob,
  type TableDetectionStrategy,
  type ExcelSheetLayout,
} from '../utils/pdf-tables.js';

let files: File[] = [];

const isPdfFile = (f: File) =>
  f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf');

const updateUI = () => {
  const fileDisplayArea = document.getElementById('file-display-area');
  const optionsPanel = document.getElementById('options-panel');

  if (!fileDisplayArea || !optionsPanel) return;

  fileDisplayArea.innerHTML = '';

  if (files.length > 0) {
    optionsPanel.classList.remove('hidden');

    files.forEach((f, index) => {
      const fileDiv = document.createElement('div');
      fileDiv.className =
        'flex items-center justify-between bg-gray-700 p-3 rounded-lg text-sm';

      const infoContainer = document.createElement('div');
      infoContainer.className = 'flex flex-col overflow-hidden';

      const nameSpan = document.createElement('div');
      nameSpan.className = 'truncate font-medium text-gray-200 text-sm mb-1';
      nameSpan.textContent = f.name;

      const metaSpan = document.createElement('div');
      metaSpan.className = 'text-xs text-gray-400';
      metaSpan.textContent = formatBytes(f.size);

      infoContainer.append(nameSpan, metaSpan);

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
    optionsPanel.classList.add('hidden');
  }
};

const resetState = () => {
  files = [];
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  if (fileInput) fileInput.value = '';
  updateUI();
};

async function convert() {
  if (files.length === 0) {
    showAlert('Chưa chọn tệp', 'Vui lòng tải lên ít nhất một tệp PDF.');
    return;
  }

  const strategy =
    ((document.getElementById('table-strategy') as HTMLSelectElement | null)
      ?.value as TableDetectionStrategy) || 'auto';
  const sheetLayout =
    ((document.getElementById('sheet-layout') as HTMLSelectElement | null)
      ?.value as ExcelSheetLayout) || 'per-table';
  const ocrScannedPages =
    (document.getElementById('ocr-scanned') as HTMLInputElement | null)
      ?.checked ?? true;

  showLoader('Đang tải bộ trích xuất bảng...');

  try {
    const pymupdf = await loadPyMuPDFMainThread();

    hideLoader();
    const decrypted = await batchDecryptIfNeeded(files);
    if (!decrypted || decrypted.length === 0) return;
    files = decrypted;

    if (files.length === 1) {
      const target = files[0];
      const baseName = target.name.replace(/\.pdf$/i, '');
      const tables = await extractTablesFromPdf(pymupdf, target, {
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

      showLoader('Đang tạo tệp Excel (.xlsx)...');
      const blob = buildExcelBlob(tables, sheetLayout);
      downloadFile(blob, `${baseName}.xlsx`);
      hideLoader();
      showAlert(
        'Hoàn tất',
        `Đã trích xuất ${tables.length} bảng sang Excel!`,
        'success',
        resetState
      );
    } else {
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      const usedNames = new Set<string>();
      let convertedCount = 0;

      for (let i = 0; i < files.length; i++) {
        const target = files[i];
        const tables = await extractTablesFromPdf(pymupdf, target, {
          strategy,
          ocrScannedPages,
          onProgress: (msg) =>
            showLoader(`(${i + 1}/${files.length}) ${target.name}: ${msg}`),
        });
        if (tables.length === 0) continue;

        const blob = buildExcelBlob(tables, sheetLayout);
        const baseName = target.name.replace(/\.pdf$/i, '');
        const zipEntry = deduplicateFileName(`${baseName}.xlsx`, usedNames);
        zip.file(zipEntry, await blob.arrayBuffer());
        convertedCount++;
      }

      if (convertedCount === 0) {
        hideLoader();
        showAlert(
          'Không tìm thấy bảng',
          'Không phát hiện bảng nào trong các tệp PDF đã chọn.'
        );
        return;
      }

      showLoader('Đang nén các tệp Excel...');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      downloadFile(zipBlob, 'pdf-to-excel.zip');
      hideLoader();
      showAlert(
        'Hoàn tất',
        `Đã chuyển đổi ${convertedCount}/${files.length} tệp PDF sang Excel!`,
        'success',
        resetState
      );
    }
  } catch (e) {
    console.error(e);
    const message = e instanceof Error ? e.message : String(e);
    showAlert('Lỗi', `Không chuyển được PDF sang Excel. ${message}`);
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
    const validFiles = Array.from(newFiles).filter(isPdfFile);

    if (validFiles.length === 0) {
      showAlert('Tệp không hợp lệ', 'Vui lòng tải lên tệp PDF (.pdf).');
      return;
    }

    files = [...files, ...validFiles];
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
