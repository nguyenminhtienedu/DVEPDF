import { showLoader, hideLoader, showAlert } from '../ui.js';
import { t } from '../i18n/i18n';
import {
  downloadFile,
  readFileAsArrayBuffer,
  formatBytes,
  getPDFDocument,
} from '../utils/helpers.js';
import { state } from '../state.js';
import { createIcons, icons } from 'lucide';
import { loadPyMuPDF } from '../utils/pymupdf-loader.js';
import type { PyMuPDFInstance } from '@/types';
import { batchDecryptIfNeeded } from '../utils/password-prompt.js';
import { deduplicateFileName } from '../utils/deduplicate-filename.js';
import { convertToDocx, recognizeIfScanned } from '../utils/pdf-to-docx.js';

// Without a warning, a long document looks like a hang.
const SLOW_NOTE = ' Tài liệu dài hoặc trang scan có thể mất vài phút.';

function recognize(file: File) {
  return recognizeIfScanned(file, {
    mode: 'auto',
    onDetect: (_kind, msg) => showLoader(msg),
    onScan: (scanCount, totalPages) =>
      showLoader(
        `Phát hiện ${scanCount}/${totalPages} trang ảnh/scan: đang nhận dạng chữ (OCR)...`
      ),
    onPage: (at, total) =>
      showLoader(`Đang nhận dạng chữ (OCR): trang ${at}/${total}...`),
  });
}

/** One file to .docx, showing the page pdf2docx is reading or writing. */
function toDocx(
  pymupdf: PyMuPDFInstance,
  file: File,
  name: string,
  decodeSpacePlaceholders: boolean
) {
  return convertToDocx(
    pymupdf,
    file,
    (writing, at, total) =>
      showLoader(
        writing
          ? `Đang tạo ${name}: trang ${at}/${total}...`
          : `Đang phân tích ${name}: trang ${at}/${total}...`
      ),
    { decodeSpacePlaceholders }
  );
}

const OCR_NOTE =
  ' Một số trang scan đã được nhận dạng chữ (OCR); vui lòng kiểm tra lại định dạng và chính tả so với bản gốc.';

document.addEventListener('DOMContentLoaded', () => {
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  const dropZone = document.getElementById('drop-zone');
  const processBtn = document.getElementById('process-btn');
  const fileDisplayArea = document.getElementById('file-display-area');
  const convertOptions = document.getElementById('convert-options');
  const fileControls = document.getElementById('file-controls');
  const addMoreBtn = document.getElementById('add-more-btn');
  const clearFilesBtn = document.getElementById('clear-files-btn');
  const backBtn = document.getElementById('back-to-tools');

  if (backBtn) {
    backBtn.addEventListener('click', () => {
      window.location.href = import.meta.env.BASE_URL;
    });
  }

  const updateUI = async () => {
    if (!fileDisplayArea || !convertOptions || !processBtn || !fileControls)
      return;

    if (state.files.length > 0) {
      fileDisplayArea.innerHTML = '';

      for (let index = 0; index < state.files.length; index++) {
        const file = state.files[index];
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
        metaSpan.textContent = `${formatBytes(file.size)} • ${t('common.loadingPageCount')}`;

        infoContainer.append(nameSpan, metaSpan);

        const removeBtn = document.createElement('button');
        removeBtn.className =
          'ml-4 text-red-400 hover:text-red-300 flex-shrink-0';
        removeBtn.innerHTML = '<i data-lucide="trash-2" class="w-4 h-4"></i>';
        removeBtn.onclick = () => {
          state.files = state.files.filter((_: File, i: number) => i !== index);
          updateUI();
        };

        fileDiv.append(infoContainer, removeBtn);
        fileDisplayArea.appendChild(fileDiv);

        try {
          const arrayBuffer = await readFileAsArrayBuffer(file);
          const pdfDoc = await getPDFDocument({ data: arrayBuffer }).promise;
          metaSpan.textContent = `${formatBytes(file.size)} • ${pdfDoc.numPages} pages`;
        } catch {
          metaSpan.textContent = `${formatBytes(file.size)} • Could not load page count`;
        }
      }

      createIcons({ icons });
      fileControls.classList.remove('hidden');
      convertOptions.classList.remove('hidden');
      (processBtn as HTMLButtonElement).disabled = false;
    } else {
      fileDisplayArea.innerHTML = '';
      fileControls.classList.add('hidden');
      convertOptions.classList.add('hidden');
      (processBtn as HTMLButtonElement).disabled = true;
    }
  };

  const resetState = () => {
    state.files = [];
    state.pdfDoc = null;
    updateUI();
  };

  const convert = async () => {
    try {
      if (state.files.length === 0) {
        showAlert('Chưa chọn tệp', 'Vui lòng chọn ít nhất một tệp PDF.');
        return;
      }

      showLoader('Đang tải bộ chuyển đổi PDF sang Word...');
      const pymupdf = await loadPyMuPDF();

      hideLoader();
      const decrypted = await batchDecryptIfNeeded(state.files);
      if (!decrypted || decrypted.length === 0) return;
      state.files = decrypted;
      showLoader('Đang chuyển đổi...');

      if (state.files.length === 1) {
        const file = state.files[0];
        showLoader(`Đang phân tích ${file.name}...`);

        const source = await recognize(file);
        showLoader(`Đang chuyển ${file.name} sang Word...${SLOW_NOTE}`);
        const docxBlob = await toDocx(
          pymupdf,
          source.file,
          file.name,
          source.remappedSpaces
        );
        const outName = file.name.replace(/\.pdf$/i, '') + '.docx';

        downloadFile(docxBlob, outName);
        hideLoader();

        const extraNote = source.recognized
          ? OCR_NOTE
          : source.repairedFonts > 0
            ? ' Đã tự động khôi phục bảng mã font tiếng Việt từ PDF.'
            : '';

        showAlert(
          'Chuyển đổi hoàn tất',
          `Đã chuyển đổi ${file.name} sang DOCX thành công.${extraNote}`,
          'success',
          () => resetState()
        );
      } else {
        const JSZip = (await import('jszip')).default;
        const zip = new JSZip();
        const usedNames = new Set<string>();
        let recognized = false;

        for (let i = 0; i < state.files.length; i++) {
          const file = state.files[i];
          showLoader(
            `Đang phân tích ${i + 1}/${state.files.length}: ${file.name}...`
          );

          const source = await recognize(file);
          recognized ||= source.recognized;
          showLoader(
            `Đang chuyển ${i + 1}/${state.files.length}: ${file.name}...${SLOW_NOTE}`
          );
          const docxBlob = await toDocx(
            pymupdf,
            source.file,
            `${i + 1}/${state.files.length}: ${file.name}`,
            source.remappedSpaces
          );
          const baseName = file.name.replace(/\.pdf$/i, '');
          const arrayBuffer = await docxBlob.arrayBuffer();
          const zipEntryName = deduplicateFileName(
            `${baseName}.docx`,
            usedNames
          );
          zip.file(zipEntryName, arrayBuffer);
        }

        showLoader('Đang tạo tệp ZIP...');
        const zipBlob = await zip.generateAsync({ type: 'blob' });

        downloadFile(zipBlob, 'converted-documents.zip');
        hideLoader();

        showAlert(
          'Chuyển đổi hoàn tất',
          `Đã chuyển đổi ${state.files.length} tệp PDF sang DOCX thành công.${recognized ? OCR_NOTE : ''}`,
          'success',
          () => resetState()
        );
      }
    } catch (e: unknown) {
      hideLoader();
      showAlert(
        'Lỗi',
        `Đã xảy ra lỗi khi chuyển đổi. Lỗi: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  };

  const handleFileSelect = (files: FileList | null) => {
    if (files && files.length > 0) {
      const pdfFiles = Array.from(files).filter(
        (f) =>
          f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
      );
      state.files = [...state.files, ...pdfFiles];
      updateUI();
    }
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
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) {
        handleFileSelect(files);
      }
    });

    fileInput.addEventListener('click', () => {
      fileInput.value = '';
    });
  }

  if (addMoreBtn) {
    addMoreBtn.addEventListener('click', () => {
      fileInput.click();
    });
  }

  if (clearFilesBtn) {
    clearFilesBtn.addEventListener('click', () => {
      resetState();
    });
  }

  if (processBtn) {
    processBtn.addEventListener('click', convert);
  }
});
