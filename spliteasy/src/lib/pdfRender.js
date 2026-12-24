// Draws every page of a PDF onto canvases, inside the app, so tickets open the same way on every phone
// (and offline). Loaded only when a PDF is opened; the legacy build also runs on older iPhones.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** Renders the PDF blob's pages into `container` for a `width` CSS px wide view (sharp up to 2x zoom). */
export async function renderPdf(blob, container, width, isCancelled) {
  const data = new Uint8Array(await blob.arrayBuffer());
  const task = pdfjs.getDocument({ data, isEvalSupported: false });
  const doc = await task.promise;
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      if (isCancelled()) return;
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const pixels = Math.min(3200, width * Math.min(window.devicePixelRatio || 1, 2) * 2);
      const viewport = page.getViewport({ scale: pixels / base.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.className = 'doc-page';
      canvas.setAttribute('aria-label', `Page ${n} of ${doc.numPages}`);
      await page.render({ canvasContext: canvas.getContext('2d'), canvas, viewport }).promise;
      if (isCancelled()) return;
      container.appendChild(canvas);
    }
  } finally {
    task.destroy();
  }
}
