import { showLoader, hideLoader, showAlert } from '../ui.js';
import { downloadFile, formatBytes } from '../utils/helpers.js';
import { createIcons, icons } from 'lucide';
import JSZip from 'jszip';
import { loadPyMuPDFMainThread } from '../utils/pymupdf-loader.js';
import { loadPdfWithPasswordPrompt } from '../utils/password-prompt.js';
import { deduplicateFileName } from '../utils/deduplicate-filename.js';
import { extractTablesFromPdf, tableRowsToCsv } from '../utils/pdf-tables.js';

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

async function extract() {
  if (!file) {
    showAlert('Chưa chọn tệp', 'Vui lòng tải lên tệp PDF trước.');
    return;
  }

  const formatRadios = document.querySelectorAll('input[name="export-format"]');
  let format = 'csv';
  formatRadios.forEach((radio: Element) => {
    if ((radio as HTMLInputElement).checked) {
      format = (radio as HTMLInputElement).value;
    }
  });

  try {
    showLoader('Đang tải bộ trích xuất bảng...');
    const pymupdf = await loadPyMuPDFMainThread();

    hideLoader();
    const pwResult = await loadPdfWithPasswordPrompt(file);
    if (!pwResult) return;
    pwResult.pdf.destroy();
    file = pwResult.file;

    const baseName = file.name.replace(/\.pdf$/i, '');
    const allTables = await extractTablesFromPdf(pymupdf, file, {
      strategy: 'auto',
      ocrScannedPages: true,
      onProgress: (msg) => showLoader(msg),
    });

    if (allTables.length === 0) {
      hideLoader();
      showAlert(
        'Không tìm thấy bảng',
        'Không phát hiện bảng nào trong tệp PDF này.'
      );
      return;
    }

    if (allTables.length === 1) {
      const table = allTables[0];
      let content: string;
      let ext: string;
      let mimeType: string;

      if (format === 'csv') {
        content = '\uFEFF' + tableRowsToCsv(table.rows);
        ext = 'csv';
        mimeType = 'text/csv;charset=utf-8;';
      } else if (format === 'json') {
        content = JSON.stringify(table.rows, null, 2);
        ext = 'json';
        mimeType = 'application/json;charset=utf-8;';
      } else {
        content = table.markdown;
        ext = 'md';
        mimeType = 'text/markdown;charset=utf-8;';
      }

      const blob = new Blob([content], { type: mimeType });
      downloadFile(blob, `${baseName}_table.${ext}`);
      hideLoader();
      showAlert(
        'Hoàn tất',
        'Đã trích xuất thành công 1 bảng!',
        'success',
        resetState
      );
    } else {
      showLoader('Đang tạo tệp ZIP...');
      const zip = new JSZip();
      const usedNames = new Set<string>();

      allTables.forEach((table, idx) => {
        const filename = `bang_${idx + 1}_trang${table.page}`;
        let content: string;
        let ext: string;

        if (format === 'csv') {
          content = '\uFEFF' + tableRowsToCsv(table.rows);
          ext = 'csv';
        } else if (format === 'json') {
          content = JSON.stringify(table.rows, null, 2);
          ext = 'json';
        } else {
          content = table.markdown;
          ext = 'md';
        }

        const entry = deduplicateFileName(`${filename}.${ext}`, usedNames);
        zip.file(entry, content);
      });

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      downloadFile(zipBlob, `${baseName}_tables.zip`);
      hideLoader();
      showAlert(
        'Hoàn tất',
        `Đã trích xuất ${allTables.length} bảng thành công!`,
        'success',
        resetState
      );
    }
  } catch (e) {
    console.error(e);
    const message = e instanceof Error ? e.message : String(e);
    showAlert('Lỗi', `Không trích xuất được bảng. ${message}`);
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
    processBtn.addEventListener('click', extract);
  }
});
