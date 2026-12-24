/**
 * imageRects.js — exact position of every embedded picture on a page.
 *
 * Question / option figures in these papers are embedded images, so their rectangles tell us precisely what belongs to a
 * picture. Cropping from "leftover ink" alone depends on guessing where a row starts and ends, and could cut a figure.
 * Vector drawings have no rectangle and are still found from the ink.
 */
const mul = (a, b) => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];
const mat = (a) => Array.from(Array.isArray(a[0]) || ArrayBuffer.isView(a[0]) ? a[0] : a);

/**
 * Pictures that are content: tick / cross icons, page-sized backgrounds and pictures with text printed over them
 * (watermarks) are left out.
 * @param runs  visible text runs of the page
 * @returns [{x0,y0,x1,y1}] in points, origin top-left
 */
export async function readImageRects(page, lib, runs = []) {
  const { OPS } = lib;
  const vp = page.getViewport({ scale: 1 });
  const { fnArray, argsArray } = await page.getOperatorList();
  const PAINT = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject]);
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [], out = [];
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i], a = argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform) ctm = mul(mat(a), ctm);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a?.[0]) ctm = mul(Array.from(a[0]), ctm); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (PAINT.has(fn)) {
      const m = mul(ctm, vp.transform);                       // an image fills the unit square of its own space
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      out.push({
        x0: Math.max(0, Math.min(...xs)), y0: Math.max(0, Math.min(...ys)),
        x1: Math.min(vp.width, Math.max(...xs)), y1: Math.min(vp.height, Math.max(...ys)),
      });
    }
  }
  const words = runs.filter((r) => r.text.trim());
  return out.filter((b) => {
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    if (w <= 0 || h <= 0 || (w <= 16 && h <= 16)) return false;          // tick / cross icons
    if (w * h > 0.5 * vp.width * vp.height) return false;                // page background
    const over = words.filter((r) => { const x = (r.x + r.x2) / 2, y = r.y - 0.3 * r.fs; return x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1; });
    return new Set(over.map((r) => Math.round(r.y))).size < 3;           // several text lines on top = watermark
  });
}

export const unionRect = (...rects) => {
  const r = rects.filter(Boolean);
  if (!r.length) return null;
  return { x0: Math.min(...r.map((b) => b.x0)), y0: Math.min(...r.map((b) => b.y0)), x1: Math.max(...r.map((b) => b.x1)), y1: Math.max(...r.map((b) => b.y1)) };
};

/** pictures whose vertical middle lies inside y0..y1 */
export const imagesBetween = (images, y0, y1) => images.filter((b) => { const c = (b.y0 + b.y1) / 2; return c >= y0 && c < y1; });
