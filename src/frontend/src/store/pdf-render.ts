import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/pdf';

/** A rectangle as fractions of the displayed page (after rotation and
 *  mirror): x, y from the top-left, w, h of the page's width and height. */
export type PageRegion = [x: number, y: number, w: number, h: number];

export interface PageImageOpts {
  rotation?: number;
  mirror?: boolean;
  /** Longest side of the output in pixels. The page — or the region — is
   *  scaled UP as well as down to reach it: schematics are small type on a
   *  large sheet, and a page drawn at its paper size in points is unreadable. */
  maxPx?: number;
  region?: PageRegion;
  format?: 'png' | 'jpeg';
}

export interface PageImage {
  base64: string;
  mime: string;
  w: number;
  h: number;
  /** Pixels per PDF point in the output. */
  scale: number;
  region: PageRegion;
}

const MAX_PX_CAP = 4096;
const MAX_SCALE = 12; // a tiny region of a page is not blown up past this

/**
 * Render a page, or a region of it, for a reader that cannot zoom — an agent
 * over MCP or the built-in assistant. Only the region is drawn (pdf.js
 * renders into a canvas the size of the region, offset by the viewport), so a
 * zoomed crop is sharp, not an enlarged full page. The canvas is filled white
 * first: pdf.js leaves the background transparent, and several vision
 * pipelines show transparency as black — a black schematic on black.
 */
export async function renderPdfPageImage(doc: PDFDocumentProxy, pageNum: number, opts: PageImageOpts = {}): Promise<PageImage> {
  const page = await doc.getPage(pageNum);
  const rotation = (page.rotate + (opts.rotation ?? 0)) % 360;
  const base = page.getViewport({ scale: 1, rotation });
  const region = clampRegion(opts.region ?? [0, 0, 1, 1]);
  // Mirroring flips the displayed page left-right; a region the caller gave
  // in displayed coordinates is taken from the other side of the unflipped one.
  const rx = opts.mirror ? 1 - region[0] - region[2] : region[0];
  const regionW = base.width * region[2], regionH = base.height * region[3];
  const maxPx = Math.min(MAX_PX_CAP, Math.max(256, Math.round(opts.maxPx ?? 2000)));
  const scale = Math.min(MAX_SCALE, maxPx / Math.max(regionW, regionH));
  const viewport = page.getViewport({
    scale, rotation,
    offsetX: -rx * base.width * scale,
    offsetY: -region[1] * base.height * scale,
  });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(regionW * scale));
  canvas.height = Math.max(1, Math.round(regionH * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (opts.mirror) { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
  await page.render({ canvas, canvasContext: ctx, viewport }).promise;

  const mime = opts.format === 'jpeg' ? 'image/jpeg' : 'image/png';
  const dataUrl = canvas.toDataURL(mime, 0.9);
  const out = { base64: dataUrl.split(',')[1], mime, w: canvas.width, h: canvas.height, scale, region };
  canvas.width = 1; canvas.height = 1; // pdf.js may still touch it; never reuse
  return out;
}

/** The old whole-page PNG, kept for callers that want exactly that. */
export async function renderPdfPageToPng(
  doc: PDFDocumentProxy,
  pageNum: number,
  opts: { rotation?: number; mirror?: boolean; maxPx?: number } = {},
): Promise<{ base64: string; w: number; h: number }> {
  const r = await renderPdfPageImage(doc, pageNum, { ...opts, format: 'png' });
  return { base64: r.base64, w: r.w, h: r.h };
}

export function clampRegion(r: readonly number[]): PageRegion {
  const c = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
  const x = c(r[0], 0, 0.99), y = c(r[1], 0, 0.99);
  return [x, y, c(r[2], 0.01, 1 - x), c(r[3], 0.01, 1 - y)];
}

/**
 * Where `text` sits on a page, as a region of the displayed page around it:
 * `size` of the page wide and tall (a quarter by default — enough to show
 * the part and what it connects to), centred on the first text run that
 * contains it, clamped to the page. Null when the page does not contain it.
 */
export async function regionAroundText(
  doc: PDFDocumentProxy, pageNum: number, text: string,
  opts: { rotation?: number; mirror?: boolean; size?: number } = {},
): Promise<PageRegion | null> {
  const want = text.trim().toLowerCase();
  if (!want) return null;
  const page = await doc.getPage(pageNum);
  const rotation = (page.rotate + (opts.rotation ?? 0)) % 360;
  const vp = page.getViewport({ scale: 1, rotation });
  const content = await page.getTextContent();
  type Item = { str: string; transform: number[]; width: number; height: number };
  const items = (content.items as unknown[]).filter((i): i is Item => typeof (i as Item).str === 'string');
  const hit = items.find(i => i.str.toLowerCase() === want) ?? items.find(i => i.str.toLowerCase().includes(want));
  if (!hit) return null;
  const [x, y] = [hit.transform[4], hit.transform[5]];
  const h = hit.height || Math.hypot(hit.transform[2], hit.transform[3]) || 8;
  const corners = [vp.convertToViewportPoint(x, y), vp.convertToViewportPoint(x + hit.width, y + h)];
  let cx = (corners[0][0] + corners[1][0]) / 2 / vp.width;
  const cy = (corners[0][1] + corners[1][1]) / 2 / vp.height;
  if (opts.mirror) cx = 1 - cx;
  const size = Math.min(1, Math.max(0.05, opts.size ?? 0.25));
  return clampRegion([Math.min(1 - size, Math.max(0, cx - size / 2)), Math.min(1 - size, Math.max(0, cy - size / 2)), size, size]);
}
