import { ClassicPreset } from 'rete';
import { BaseWorkflowNode } from './base-node';
import { pdfSocket } from '../sockets';
import type { SocketData } from '../types';
import { requirePdfInput, extractAllPdfs } from '../types';
import { downloadFile } from '../../utils/helpers.js';
import { loadPyMuPDFMainThread } from '../../utils/pymupdf-loader.js';
import { deduplicateFileName } from '../../utils/deduplicate-filename.js';
import { extractTablesFromPdf, buildCsvBlob } from '../../utils/pdf-tables.js';
import { wfError } from '../errors';

export class PdfToCsvNode extends BaseWorkflowNode {
  readonly category = 'Output' as const;
  readonly icon = 'ph-file-csv';
  readonly description = 'Extract tables from PDF to CSV';

  constructor() {
    super('PDF to CSV');
    this.addInput('pdf', new ClassicPreset.Input(pdfSocket, 'PDF'));
  }

  private async extractCsvBlob(
    bytes: Uint8Array,
    filename: string
  ): Promise<Blob | null> {
    const pymupdf = await loadPyMuPDFMainThread();
    const file = new File([new Uint8Array(bytes)], filename, {
      type: 'application/pdf',
    });
    const tables = await extractTablesFromPdf(pymupdf, file, {
      strategy: 'auto',
      ocrScannedPages: true,
    });
    if (tables.length === 0) return null;
    return buildCsvBlob(tables);
  }

  async data(
    inputs: Record<string, SocketData[]>
  ): Promise<Record<string, SocketData>> {
    const pdfInputs = requirePdfInput(inputs, 'PDF to CSV');
    const allPdfs = extractAllPdfs(pdfInputs);

    if (allPdfs.length === 1) {
      const csvBlob = await this.extractCsvBlob(
        allPdfs[0].bytes,
        allPdfs[0].filename
      );
      if (!csvBlob) {
        throw new Error(wfError('pdfToCsvNoTables'));
      }
      const name = allPdfs[0].filename.replace(/\.pdf$/i, '') + '.csv';
      downloadFile(csvBlob, name);
    } else {
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      const usedNames = new Set<string>();
      let count = 0;
      for (const pdf of allPdfs) {
        const csvBlob = await this.extractCsvBlob(pdf.bytes, pdf.filename);
        if (!csvBlob) continue;
        const name = deduplicateFileName(
          pdf.filename.replace(/\.pdf$/i, '') + '.csv',
          usedNames
        );
        zip.file(name, await csvBlob.arrayBuffer());
        count++;
      }
      if (count === 0) {
        throw new Error(wfError('pdfToCsvNoTables'));
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      downloadFile(zipBlob, 'csv_files.zip');
    }

    return {};
  }
}
