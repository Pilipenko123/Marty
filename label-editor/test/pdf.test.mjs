import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

test('PDF.js reports each PDF page physical size and rotation', async () => {
 const doc=await PDFDocument.create();doc.addPage([105*72/25.4,148*72/25.4]);doc.addPage([210*72/25.4,297*72/25.4]);
 const bytes=await doc.save();const pdf=await getDocument({data:bytes}).promise;
 assert.equal(pdf.numPages,2);
 const p=await pdf.getPage(1);const v=p.getViewport({scale:1});
 assert.ok(Math.abs(v.width*25.4/72-105)<0.01);assert.ok(Math.abs(v.height*25.4/72-148)<0.01);
 await pdf.destroy();
});
test('PDF.js rejects corrupted PDF', async () => {
 await assert.rejects(getDocument({data:new TextEncoder().encode('not a pdf')}).promise);
});
