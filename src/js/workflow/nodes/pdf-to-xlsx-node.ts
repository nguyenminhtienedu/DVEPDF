import { ClassicPreset } from 'rete';
import { BaseWorkflowNode } from './base-node';
import { pdfSocket } from '../sockets';
import type { SocketData } from '../types';
import { requirePdfInput, extractAllPdfs } from '../types';
import { downloadFile } from '../../utils/helpers.js';
import { loadPyMuPDFMainThread } from '../../utils/pymupdf-loader.js';
import { deduplicateFileName } from '../../utils/deduplicate-filename.js';
import { extractTablesFromPdf, buildExcelBlob } from '../../utils/pdf-tables.js';
import { wfError } from '../errors';

export class PdfToXlsxNode extends BaseWorkflowNode {
  readonly category = 'Output' as const;
  readonly icon = 'ph-microsoft-excel-logo';
  readonly description = 'Extract tables from PDF to Excel';

  constructor() {
    super('PDF to Excel');
    this.addInput('pdf', new ClassicPreset.Input(pdfSocket, 'PDF'));
  }

  private async convertToXlsx(
    bytes: Uint8Array,
    filename: string
  ): Promise<{ blob: Blob; name: string }> {
    const pymupdf = await loadPyMuPDFMainThread();
    const file = new File([new Uint8Array(bytes)], filename, {
      type: 'application/pdf',
    });
    const allTables = await extractTablesFromPdf(pymupdf, file, {
      strategy: 'auto',
      ocrScannedPages: true,
    });

    if (allTables.length === 0) {
      throw new Error(wfError('pdfToXlsxNoTables', { file: filename }));
    }

    const xlsxBlob = buildExcelBlob(allTables, 'per-table');
    const name = filename.replace(/\.pdf$/i, '') + '.xlsx';
    return { blob: xlsxBlob, name };
  }

  async data(
    inputs: Record<string, SocketData[]>
  ): Promise<Record<string, SocketData>> {
    const pdfInputs = requirePdfInput(inputs, 'PDF to Excel');
    const allPdfs = extractAllPdfs(pdfInputs);

    if (allPdfs.length === 1) {
      const { blob, name } = await this.convertToXlsx(
        allPdfs[0].bytes,
        allPdfs[0].filename
      );
      downloadFile(blob, name);
    } else {
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      const usedNames = new Set<string>();
      for (const pdf of allPdfs) {
        const { blob, name } = await this.convertToXlsx(
          pdf.bytes,
          pdf.filename
        );
        const entry = deduplicateFileName(name, usedNames);
        zip.file(entry, await blob.arrayBuffer());
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      downloadFile(zipBlob, 'xlsx_files.zip');
    }

    return {};
  }
}
