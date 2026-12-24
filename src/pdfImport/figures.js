/**
 * figures.js  (browser only: uses the rendered page from imageCrop.js)
 *
 * Splits the non-text ink of a question region into separate figures (tables, diagrams, formula images)
 * and remembers WHERE each one sits relative to the text lines, so the question html can carry
 * [[QUESTION_IMAGE_n]] tokens between the right lines instead of dropping every picture at the end.
 *
 * A figure that shares a text line with words (formula image in the middle of a sentence, picture next to text)
 * is cropped together with those lines ("mixed"), exactly as the old single-crop code did, but only for the lines
 * it touches, not for the whole question.
 */
import { inkBBox, rowProfile, bandsOf, isRuleBand, cropToBlob } from './imageCrop.js';
import { hasIndic } from './parsePaper.js';

// same box the extractors use for "box(r, 1.0, 0.3)"
const runBox = (r) => {
  const ind = hasIndic(r.text);
  return { x0: r.x - 0.7, x1: r.x2 + 0.7, y0: r.y - (ind ? 1.45 : 1.0) * r.fs, y1: r.y + (ind ? 0.7 : 0.3) * r.fs };
};
const overlapV = (ln, a) => Math.min(ln.y + 0.25 * ln.fs, a.y1) - Math.max(ln.y - 0.85 * ln.fs, a.y0);

/**
 * @param R       rasterised page with buildInk() already applied
 * @param region  question region in points ({x0,y0,x1,y1}) — text boxes are already masked out of R.resid
 * @param lines   the question's text lines (objects from buildLines; they are referenced by `covers`)
 * @returns figures in reading order: { image, y, rect, mixed, covers: Line[] }
 *          `covers` = text lines that are part of the picture (a table's own text, words beside a formula …).
 *          Their text is NOT repeated in the html; the picture stands in for them.
 */
export async function cropQuestionFigures(R, region, lines, images = []) {
  if (!(region.y1 - region.y0 > 2)) return [];
  const dom = lines.length ? [...lines].map((l) => l.fs).sort((a, b) => a - b)[Math.floor(lines.length / 2)] : 10;
  const gap = Math.max(2, Math.round(0.5 * dom * R.scale));       // bridge blank rows inside one figure (table rows, diagram labels)
  const prof = rowProfile(R, R.resid, region);
  const bands = bandsOf(prof, gap).filter((b) => !isRuleBand(prof, b));

  let figs = [];
  for (const band of bands) {
    const ink = inkBBox(R, R.resid, { x0: region.x0, x1: region.x1, y0: band.y0, y1: band.y1 });
    if (ink) figs.push({ ink, rect: { ...ink }, covers: new Set(), mixed: false });
  }
  // an embedded picture is one figure as a whole (chart title, axis labels, pale areas and all): the ink pieces inside
  // it overlap its rectangle and are merged into it below
  for (const b of images) figs.push({ ink: { ...b }, rect: { ...b }, covers: new Set(), mixed: false });
  if (!figs.length) return [];

  const runs = lines.flatMap((l) => l.runs);
  const boxes = runs.map(runBox);
  for (const f of figs) {
    for (const ln of lines) {
      if (overlapV(ln, f.ink) < 2.2) continue;
      f.covers.add(ln);
      if (ln.x0 < f.ink.x0 - 1 || ln.x2 > f.ink.x1 + 1) f.mixed = true;      // words beside / around the picture
    }
    if (f.mixed) {
      const bs = [...f.covers].flatMap((ln) => ln.runs.map(runBox));
      f.rect = {
        x0: Math.min(f.ink.x0, ...bs.map((b) => b.x0)), y0: Math.min(f.ink.y0, ...bs.map((b) => b.y0)),
        x1: Math.max(f.ink.x1, ...bs.map((b) => b.x1)), y1: Math.max(f.ink.y1, ...bs.map((b) => b.y1)),
      };
    }
  }

  // figures whose (expanded) areas touch are one picture
  figs.sort((a, b) => a.rect.y0 - b.rect.y0);
  const merged = [];
  for (const f of figs) {
    const last = merged[merged.length - 1];
    if (last && f.rect.y0 < last.rect.y1) {
      last.rect = { x0: Math.min(last.rect.x0, f.rect.x0), y0: Math.min(last.rect.y0, f.rect.y0), x1: Math.max(last.rect.x1, f.rect.x1), y1: Math.max(last.rect.y1, f.rect.y1) };
      f.covers.forEach((l) => last.covers.add(l));
      last.mixed = last.mixed || f.mixed;
    } else merged.push(f);
  }

  const out = [];
  for (const f of merged) {
    const image = await cropToBlob(R, f.rect, { pad: 3, clip: region, avoid: f.mixed ? [] : boxes });
    out.push({ image, y: (f.rect.y0 + f.rect.y1) / 2, top: f.rect.y0, rect: f.rect, mixed: f.mixed, covers: [...f.covers] });
  }
  return out;
}
