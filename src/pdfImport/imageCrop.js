/**
 * imageCrop.js  (browser only: needs <canvas>)
 * Renders a pdf.js page ONCE and answers geometry questions about it:
 *   - where is there ink that real text does not explain (= a figure, formula image, table …)?
 *   - what is the vertical ink profile of a column (to split option rows that have no borders)?
 *   - is a tick / cross icon green or red?
 * Everything is done on typed arrays so a 100-question page stays fast.
 */

// Darker than this = ink. Cell borders (#ccc = 204), frames (#99999b = 153) and the watermarks are lighter.
export const INK_LUMINANCE = 145;

export async function rasterizePage(page, scale = 3) {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, canvas, viewport }).promise;
  const w = canvas.width, h = canvas.height;
  const data = ctx.getImageData(0, 0, w, h).data;
  const lum = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < lum.length; i += 4, j++) lum[j] = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) | 0;
  return { canvas, ctx, data, lum, w, h, scale, pageW: viewport.width / scale, pageH: viewport.height / scale, dark: null, resid: null };
}

export function releaseRaster(R) { R.canvas.width = R.canvas.height = 0; R.data = R.lum = R.dark = R.resid = R.medium = null; }

const px = (R, r) => ({
  x0: Math.max(0, Math.floor(r.x0 * R.scale)), y0: Math.max(0, Math.floor(r.y0 * R.scale)),
  x1: Math.min(R.w, Math.ceil(r.x1 * R.scale)), y1: Math.min(R.h, Math.ceil(r.y1 * R.scale)),
});

function paint(R, arr, rects) {
  for (const r of rects) {
    const p = px(R, r);
    for (let y = p.y0; y < p.y1; y++) arr.fill(0, y * R.w + p.x0, y * R.w + Math.max(p.x0, p.x1));
  }
}

/**
 * hard: rectangles that are never content (info box, browser header/footer) → removed from every analysis
 * soft: rectangles explained by text / icons → removed only from the "residual" (non-text) ink
 */
export function buildInk(R, hard, soft) {
  const n = R.w * R.h;
  R.dark = new Uint8Array(n);
  for (let j = 0; j < n; j++) R.dark[j] = R.lum[j] < INK_LUMINANCE ? 1 : 0;
  paint(R, R.dark, hard);
  R.resid = R.dark.slice();
  paint(R, R.resid, soft);
  // tolerant mask used only to recognise long cell-border rules (they turn pinkish/dashed where a watermark overlaps them)
  R.medium = new Uint8Array(n);
  for (let j = 0; j < n; j++) R.medium[j] = R.lum[j] < 205 ? 1 : 0;
  paint(R, R.medium, hard);
}

/** Is pixel-row `gy` (within columns x0..x1) a long cell-border rule? */
function ruleRow(R, gy, x0, x1, frac = 0.85) {
  if (!R.medium) return false;
  let n = 0;
  const base = gy * R.w;
  for (let x = x0; x < x1; x++) n += R.medium[base + x];
  return n >= frac * (x1 - x0);
}

/**
 * Bounding box (points) of set pixels of `arr` in `rect`. Long rules that span the whole rectangle (cell frames)
 * are peeled off the edges first, so only real content decides the box.
 */
export function inkBBox(R, arr, rect, { minPixels = 14 } = {}) {
  const p = px(R, rect), w = p.x1 - p.x0, h = p.y1 - p.y0;
  if (w < 2 || h < 2) return null;
  const rows = new Int32Array(h), cols = new Int32Array(w);
  const skipRow = new Uint8Array(h);
  let total = 0;
  for (let y = 0; y < h; y++) {
    const base = (p.y0 + y) * R.w + p.x0;
    let any = false;
    for (let x = 0; x < w; x++) if (arr[base + x]) { any = true; break; }
    if (any && ruleRow(R, p.y0 + y, p.x0, p.x1)) { skipRow[y] = 1; continue; }   // cell border, not content
    for (let x = 0; x < w; x++) if (arr[base + x]) { rows[y]++; cols[x]++; total++; }
  }
  if (total < minPixels) return null;
  let top = 0, bot = h - 1, left = 0, right = w - 1;
  for (let k = 0; k < 14 && top <= bot && rows[top] >= 0.97 * w; k++) top++;     // full-width rules at the top / bottom
  for (let k = 0; k < 14 && bot >= top && rows[bot] >= 0.97 * w; k++) bot--;
  const hh = bot - top + 1;
  if (hh <= 0) return null;
  const colCount = (x) => { let c = 0; for (let y = top; y <= bot; y++) if (!skipRow[y]) c += arr[(p.y0 + y) * R.w + p.x0 + x]; return c; };
  for (let k = 0; k < 14 && left <= right && colCount(left) >= 0.97 * hh; k++) left++;  // full-height rules left / right
  for (let k = 0; k < 14 && right >= left && colCount(right) >= 0.97 * hh; k++) right--;
  let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1, count = 0;
  for (let y = top; y <= bot; y++) {
    if (skipRow[y]) continue;
    const base = (p.y0 + y) * R.w + p.x0;
    for (let x = left; x <= right; x++) if (arr[base + x]) { count++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  if (count < minPixels) return null;
  return { x0: (p.x0 + minX) / R.scale, y0: (p.y0 + minY) / R.scale, x1: (p.x0 + maxX + 1) / R.scale, y1: (p.y0 + maxY + 1) / R.scale };
}

/** Ink pixels per pixel-row inside `rect`, skipping `exclude` rectangles. Returns {y0px, counts}. */
export function rowProfile(R, arr, rect, exclude = []) {
  const p = px(R, rect), h = Math.max(0, p.y1 - p.y0), w = Math.max(0, p.x1 - p.x0);
  const ex = exclude.map((e) => px(R, e));
  const counts = new Int32Array(h);
  for (let y = 0; y < h; y++) {
    const gy = p.y0 + y, base = gy * R.w;
    const skip = ex.filter((e) => gy >= e.y0 && gy < e.y1);
    let c = 0;
    for (let x = p.x0; x < p.x1; x++) {
      if (!arr[base + x]) continue;
      let hit = false;
      for (const e of skip) if (x >= e.x0 && x < e.x1) { hit = true; break; }
      if (!hit) c++;
    }
    if (c > 0 && ruleRow(R, gy, p.x0, p.x1)) c = 0;     // long cell-border rule: never part of a band
    counts[y] = c;
  }
  return { y0: p.y0 / R.scale, scale: R.scale, counts, width: w };
}

/** Contiguous runs of non-empty pixel rows → [{y0,y1}] in points. Gaps of <= `gap` rows are bridged. */
export function bandsOf(profile, gap = 1) {
  const { counts, scale, y0 } = profile;
  const out = [];
  let s = -1, blank = 0;
  for (let i = 0; i <= counts.length; i++) {
    const on = i < counts.length && counts[i] > 0;
    if (on) { if (s < 0) s = i; blank = 0; }
    else if (s >= 0) { blank++; if (blank > gap || i === counts.length) { out.push({ y0: y0 + s / scale, y1: y0 + (i - blank + 1) / scale }); s = -1; blank = 0; } }
  }
  return out;
}

/** A band that is just a long thin horizontal rule (cell border) rather than content. */
export function isRuleBand(profile, band, { frac = 0.85, maxH = 4.5 } = {}) {
  if (band.y1 - band.y0 > maxH) return false;
  const a = Math.round((band.y0 - profile.y0) * profile.scale), b = Math.round((band.y1 - profile.y0) * profile.scale);
  let peak = 0;
  for (let i = Math.max(0, a); i <= Math.min(profile.counts.length - 1, b); i++) peak = Math.max(peak, profile.counts[i]);
  return peak >= frac * profile.width;
}

/** Row (points) with the least ink between two y's — the natural cut between two touching rows. */
export function quietestRow(profile, ya, yb) {
  const { counts, scale, y0 } = profile;
  const a = Math.max(0, Math.round((ya - y0) * scale)), b = Math.min(counts.length - 1, Math.round((yb - y0) * scale));
  const mid = (a + b) / 2;
  let best = a;
  for (let i = a; i <= b; i++) if (counts[i] < counts[best] || (counts[i] === counts[best] && Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return y0 + best / scale;
}

/** First x (points) in [from,to] of a tall dark vertical rule (page frame) over the rows y0..y1; null if none. */
export function frameColumn(R, arr, from, to, y0, y1, cover = 0.6) {
  const p = px(R, { x0: from, x1: to, y0, y1 }), h = p.y1 - p.y0;
  if (h < 8) return null;
  for (let x = p.x0; x < p.x1; x++) {
    let n = 0;
    for (let y = p.y0; y < p.y1; y++) n += arr[y * R.w + x];
    if (n >= cover * h) return x / R.scale;
  }
  return null;
}

/** Colour census of a region: clearly green / red pixels (tick / cross icons). */
export function colourCensus(R, rect) {
  const p = px(R, rect);
  let green = 0, red = 0;
  for (let y = p.y0; y < p.y1; y++) {
    for (let x = p.x0, i = (y * R.w + p.x0) * 4; x < p.x1; x++, i += 4) {
      const r = R.data[i], g = R.data[i + 1], b = R.data[i + 2];
      if (g > r + 40 && g > b + 40) green++; else if (r > g + 80 && r > b + 80) red++;
    }
  }
  return { green, red };
}

/** Is most of the outline light grey? Then it is a chart / photo with its own background, which whitening would speckle. */
function hasShadedBackground(R, rect) {
  const p = px(R, rect);
  let shaded = 0, total = 0;
  const look = (x, y) => { const v = R.lum[y * R.w + x]; total++; if (v > 150 && v < 248) shaded++; };
  for (let x = p.x0 + 2; x < p.x1 - 2; x++) { look(x, p.y0 + 2); look(x, p.y1 - 3); }
  for (let y = p.y0 + 2; y < p.y1 - 2; y++) { look(p.x0 + 2, y); look(p.x1 - 3, y); }
  return total > 0 && shaded > 0.6 * total;
}

/**
 * Crop `rect` (points) out of the rendered page as a PNG blob. Padding never grows into neighbouring text
 * (`avoid`) and never leaves the cell (`clip`). The pale-pink site watermark is wiped to white.
 */
export async function cropToBlob(R, rect, { pad = 2, clip = null, avoid = [], whiteout = [], removeWatermark = true } = {}) {
  const r = { x0: rect.x0 - pad, y0: rect.y0 - pad, x1: rect.x1 + pad, y1: rect.y1 + pad };
  for (const a of avoid) {
    const h = a.x0 < rect.x1 && a.x1 > rect.x0, v = a.y0 < rect.y1 && a.y1 > rect.y0;
    if (h && a.y0 < rect.y0 && a.y1 > r.y0) r.y0 = Math.min(rect.y0, Math.max(r.y0, a.y1));
    if (h && a.y1 > rect.y1 && a.y0 < r.y1) r.y1 = Math.max(rect.y1, Math.min(r.y1, a.y0));
    if (v && a.x0 < rect.x0 && a.x1 > r.x0) r.x0 = Math.min(rect.x0, Math.max(r.x0, a.x1));
    if (v && a.x1 > rect.x1 && a.x0 < r.x1) r.x1 = Math.max(rect.x1, Math.min(r.x1, a.x0));
  }
  if (clip) {
    r.x0 = Math.max(r.x0, Math.min(clip.x0, rect.x0)); r.y0 = Math.max(r.y0, Math.min(clip.y0, rect.y0));
    r.x1 = Math.min(r.x1, Math.max(clip.x1, rect.x1)); r.y1 = Math.min(r.y1, Math.max(clip.y1, rect.y1));
  }
  const p = px(R, r), w = p.x1 - p.x0, h = p.y1 - p.y0;
  const out = document.createElement('canvas');
  out.width = Math.max(1, w); out.height = Math.max(1, h);
  const octx = out.getContext('2d', { willReadFrequently: true });
  octx.drawImage(R.canvas, p.x0, p.y0, w, h, 0, 0, w, h);
  octx.fillStyle = '#fff';
  for (const wo of whiteout) {    // e.g. the tick/cross icon and the "A." label next to an option
    octx.fillRect(wo.x0 * R.scale - p.x0, wo.y0 * R.scale - p.y0, (wo.x1 - wo.x0) * R.scale, (wo.y1 - wo.y0) * R.scale);
  }
  if (removeWatermark && !hasShadedBackground(R, rect)) {
    const img = octx.getImageData(0, 0, out.width, out.height), d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const rr = d[i], g = d[i + 1], b = d[i + 2];
      // pale tint of one hue (pink Adda247 logo, blue prepp logo, grey candidate-id text): light, low saturation, not neutral white
      const mx = Math.max(rr, g, b), mn = Math.min(rr, g, b);
      if (mn > 150 && mx - mn > 3 && mx - mn < 60 && mx > 195) { d[i] = d[i + 1] = d[i + 2] = 255; }
      else if (mx - mn < 6 && mn >= 222) { d[i] = d[i + 1] = d[i + 2] = 255; }      // light-grey candidate-id watermark text
    }
    octx.putImageData(img, 0, 0);
  }
  const blob = await new Promise((res) => out.toBlob(res, 'image/png'));
  return { blob, width: out.width, height: out.height, scale: R.scale };
}
