import { ClassicPreset } from 'rete';
import { BaseWorkflowNode } from './base-node';
import { pdfSocket } from '../sockets';
import type { SocketData } from '../types';
import { requirePdfInput, extractAllPdfs } from '../types';
import { downloadFile } from '../../utils/helpers.js';
import { loadPyMuPDF } from '../../utils/pymupdf-loader.js';
import { deduplicateFileName } from '../../utils/deduplicate-filename.js';
import { convertToDocx, recognizeIfScanned } from '../../utils/pdf-to-docx.js';

export class PdfToDocxNode extends BaseWorkflowNode {
  readonly category = 'Output' as const;
  readonly icon = 'ph-microsoft-word-logo';
  readonly description = 'Convert PDF to Word document';

  constructor() {
    super('PDF to Word');
    this.addInput('pdf', new ClassicPreset.Input(pdfSocket, 'PDF'));
  }

  async data(
    inputs: Record<string, SocketData[]>
  ): Promise<Record<string, SocketData>> {
    const pdfInputs = requirePdfInput(inputs, 'PDF to Word');
    const allPdfs = extractAllPdfs(pdfInputs);
    const pymupdf = await loadPyMuPDF();

    if (allPdfs.length === 1) {
      const rawFile = new File(
        [new Uint8Array(allPdfs[0].bytes)],
        allPdfs[0].filename,
        { type: 'application/pdf' }
      );
      const source = await recognizeIfScanned(rawFile, { mode: 'auto' });
      const docxBlob = await convertToDocx(pymupdf, source.file, undefined, {
        decodeSpacePlaceholders: source.remappedSpaces,
      });
      const name = allPdfs[0].filename.replace(/\.pdf$/i, '') + '.docx';
      downloadFile(docxBlob, name);
    } else {
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      const usedNames = new Set<string>();
      for (const pdf of allPdfs) {
        const rawFile = new File([new Uint8Array(pdf.bytes)], pdf.filename, {
          type: 'application/pdf',
        });
        const source = await recognizeIfScanned(rawFile, { mode: 'auto' });
        const docxBlob = await convertToDocx(pymupdf, source.file, undefined, {
          decodeSpacePlaceholders: source.remappedSpaces,
        });
        const name = deduplicateFileName(
          pdf.filename.replace(/\.pdf$/i, '') + '.docx',
          usedNames
        );
        const arrayBuffer = await docxBlob.arrayBuffer();
        zip.file(name, arrayBuffer);
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      downloadFile(zipBlob, 'docx_files.zip');
    }

    return {};
  }
}
