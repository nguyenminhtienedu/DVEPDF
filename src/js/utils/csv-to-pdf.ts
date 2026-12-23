import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import Papa from 'papaparse';
import { getFontForLanguage } from './font-loader.js';

export interface CsvToPdfOptions {
  onProgress?: (percent: number, message: string) => void;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    );
  }
  return btoa(binary);
}

/**
 * Convert a CSV file to PDF using jsPDF and autotable with embedded Unicode
 * font support so Vietnamese diacritics render cleanly.
 */
export async function convertCsvToPdf(
  file: File,
  options?: CsvToPdfOptions
): Promise<Blob> {
  const { onProgress } = options || {};

  onProgress?.(10, 'Đang đọc tệp CSV...');

  let fontBase64: string | null = null;
  try {
    const fontBuffer = await getFontForLanguage('vie');
    fontBase64 = arrayBufferToBase64(fontBuffer);
  } catch (err) {
    console.warn('[CSV2PDF] Unicode font unavailable, falling back:', err);
  }

  return new Promise((resolve, reject) => {
    Papa.parse(file, {
      encoding: 'UTF-8',
      complete: (results) => {
        try {
          onProgress?.(50, 'Đang tạo tệp PDF...');

          const data = results.data as string[][];

          // Strip UTF-8 BOM on first cell if present and drop empty rows
          if (data[0]?.[0]) {
            data[0][0] = data[0][0].replace(/^\uFEFF/, '');
          }
          const filteredData = data.filter((row) =>
            row.some((cell) => cell && cell.trim() !== '')
          );

          if (filteredData.length === 0) {
            reject(new Error('Tệp CSV trống'));
            return;
          }

          const doc = new jsPDF({
            orientation: 'landscape',
            unit: 'mm',
            format: 'a4',
          });

          if (fontBase64) {
            doc.addFileToVFS('NotoSans-Regular.ttf', fontBase64);
            doc.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
            doc.addFont('NotoSans-Regular.ttf', 'NotoSans', 'bold');
            doc.setFont('NotoSans', 'normal');
          }

          const headers = filteredData[0];
          const rows = filteredData.slice(1);

          onProgress?.(70, 'Đang dàn bảng...');

          autoTable(doc, {
            head: [headers],
            body: rows,
            startY: 20,
            styles: {
              font: fontBase64 ? 'NotoSans' : 'helvetica',
              fontSize: 9,
              cellPadding: 3,
              overflow: 'linebreak',
              cellWidth: 'wrap',
            },
            headStyles: {
              font: fontBase64 ? 'NotoSans' : 'helvetica',
              fillColor: [41, 128, 185],
              textColor: 255,
              fontStyle: 'bold',
            },
            alternateRowStyles: {
              fillColor: [245, 245, 245],
            },
            margin: { top: 20, left: 10, right: 10 },
            theme: 'striped',
          });

          onProgress?.(90, 'Đang hoàn tất PDF...');
          const pdfBlob = doc.output('blob');
          onProgress?.(100, 'Hoàn tất!');
          resolve(pdfBlob);
        } catch (error) {
          reject(error);
        }
      },
      error: (error) => {
        reject(new Error(`Không đọc được tệp CSV: ${error.message}`));
      },
    });
  });
}
