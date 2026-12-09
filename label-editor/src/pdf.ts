import * as pdfjs from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
pdfjs.GlobalWorkerOptions.workerSrc = worker;
export async function readPdf(data: string) { const bytes = Uint8Array.from(atob(data.split(',')[1]), c=>c.charCodeAt(0)); return pdfjs.getDocument({ data: bytes }).promise; }
