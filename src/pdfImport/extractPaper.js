/**
 * extractPaper.js — public API.
 *
 *   const paper = await extractPaper(file, { onProgress });
 *
 * Reads browser-printed candidate "response sheets" (iON / Adda247 / Prepp style): per question a "Q.n" label,
 * the question, an "Ans" row with the options (A–D or 1–4), the correct one in green with a tick, and optionally a
 * "Question ID … Status … Chosen Option" box. Nothing is hard-coded to one layout: labels, columns and rows are
 * located from the text itself and from the rendered ink. Everything runs in the browser.
 */
import { readTextRuns } from './pdfRuns.js';
import { cropQuestionFigures } from './figures.js';
import { readImageRects, unionRect, imagesBetween } from './imageRects.js';
import { rasterizePage, releaseRaster, buildInk, inkBBox, rowProfile, bandsOf, isRuleBand, quietestRow, frameColumn, colourCensus, cropToBlob } from './imageCrop.js';
import {
  splitHiddenText, buildLines, splitSegments, linesToText, linesToHtml, parseHeader, factorOutPassages, hasIndic,
  isChromeLine, INFO_LABEL, parseInfo, chosenToLabel, isGreen, isRed,
} from './parsePaper.js';
import { fixGujaratiVisualOrder, looksVisualOrder } from './gujaratiFix.js';
import { createActualTextReader, readFontInfo } from './actualText.js';

const Q_LABEL = /^Q\.?\s*(\d+)$/i;
const OPT_LABEL = /^\s*\(?([A-Ea-e]|[1-9])[.)]\s?/;
const SECTION = /^Section\s*:/i;
const EXTRACTOR_VERSION = 2;

// Indic scripts put marks well above and below the line, so their text boxes are taller
const box = (r, up = 1.15, down = 0.4, padX = 0.7) => {
  const ind = hasIndic(r.text);
  return { x0: r.x - padX, x1: r.x2 + padX, y0: r.y - (ind ? Math.max(up, 1.45) : up) * r.fs, y1: r.y + (ind ? Math.max(down, 0.7) : down) * r.fs };
};
const inside = (b, x, y) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
const median = (a) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : null; };

export async function toBytes(src) {
  if (typeof src === 'string') return new Uint8Array(await (await fetch(src)).arrayBuffer());
  if (src instanceof Uint8Array) return src;
  if (src instanceof ArrayBuffer) return new Uint8Array(src);
  return new Uint8Array(await src.arrayBuffer());
}

/** Read one page into content lines, labels, info boxes… (no pixels needed yet). */
async function readPage(page, lib, pageNo, readActual, fontInfo) {
  const vp = page.getViewport({ scale: 1 });
  const pageW = vp.width, pageH = vp.height;
  // PDFium keeps the exact logical text of every Indic cluster in /ActualText (pdf.js drops it): use it when present
  const actual = readActual ? await readActual(page.ref) : null;
  const allRuns = await readTextRuns(page, lib, { actual, fontInfo });
  const actualTextUsed = allRuns.actualTextUsed ?? 0;
  const raw = allRuns.filter((r) => !r.rotated);
  const { visible, sections: whiteBars } = splitHiddenText(raw);

  // 1. browser header/footer and the "Question ID … Chosen Option" boxes are not content
  const lines0 = buildLines(visible);
  const hard = [];   // rectangles that must never be analysed as content
  const chromeLines = lines0.filter((l) => isChromeLine(l.text, l.y, pageH));
  for (const l of chromeLines) hard.push({ x0: l.x0 - 2, x1: l.x2 + 2, y0: l.y - 1.2 * l.fs, y1: l.y + 0.5 * l.fs });
  const infoLines = lines0.filter((l) => !chromeLines.includes(l) && splitSegments(l).some((s) => INFO_LABEL.test(s.text.trim())));
  // group info lines into boxes: consecutive lines (pitch < 3 line heights) sharing the same column
  const groups = [];
  for (const l of infoLines.sort((a, b) => a.y - b.y)) {
    const g = groups[groups.length - 1];
    if (g && l.y - g.lines[g.lines.length - 1].y < 3 * l.fs) g.lines.push(l); else groups.push({ lines: [l] });
  }
  for (const g of groups) {
    const segs = g.lines.flatMap((l) => splitSegments(l));
    const fs = g.lines[0].fs;
    const lastY = g.lines[g.lines.length - 1].y;
    const x0 = Math.min(...segs.map((s) => s.x)) - 10, x1 = Math.max(...segs.map((s) => s.x2)) + 10;
    // a wrapped "Status" value adds one more line below the last label line when "Chosen Option" is missing; be generous
    g.rect = { x0, x1, y0: g.lines[0].y - 1.15 * fs - 7, y1: lastY + 0.5 * fs + 7 };
    g.y = g.lines[0].y;
    hard.push(g.rect);
  }
  // runs inside a hard rectangle are dropped (everything else stays)
  const runs = visible.filter((r) => !hard.some((h) => inside(h, (r.x + r.x2) / 2, r.y - 0.3 * r.fs)));
  const lines = buildLines(runs);
  for (const l of lines) l.segs = splitSegments(l);

  // 2. section bars ("Section : Part A …"), white or grey
  const sections = [...whiteBars.map((b) => ({ y: b.y, name: b.name }))];
  for (const l of lines) {
    if (SECTION.test(l.text) && l.segs[0]?.x < pageW * 0.4) sections.push({ y: l.y, name: l.text.replace(SECTION, '').replace(/\s*\|\s*/g, ' ').trim(), line: l });
  }
  const sectionLines = new Set(sections.map((s) => s.line).filter(Boolean));
  const content = lines.filter((l) => !sectionLines.has(l));

  // 3. block anchors
  const qLabels = [];
  for (const l of content) {
    const s = l.segs[0];
    if (s && s.x < pageW * 0.3 && Q_LABEL.test(s.text.trim())) qLabels.push({ ...s, num: +s.text.trim().match(Q_LABEL)[1], line: l });
  }
  qLabels.sort((a, b) => a.y - b.y);
  return { pageNo, pageW, pageH, actualTextUsed, fontsSeen: allRuns.fontsSeen ?? [], runs, allRuns: raw, lines: content, sections, qLabels, infoGroups: groups, hard, headerLines: lines.filter((l) => !chromeLines.includes(l)) };
}

export async function extractPaper(source, opts = {}) {
  const { scale = 3, onProgress, signal, fileName = source?.name ?? null } = opts;
  const lib = opts.pdfjsLib ?? (await import('pdfjs-dist'));
  const bytes = await toBytes(source);
  const doc = await lib.getDocument({ data: bytes.slice(), fontExtraProperties: true }).promise;      // pdf.js may detach the buffer it is given
  const readActual = opts.useActualText === false ? null : createActualTextReader(bytes);
  const fontInfo = readFontInfo(bytes);                  // bold / italic as declared in the PDF's font descriptors
  let producer = '';
  try { producer = (await doc.getMetadata())?.info?.Producer ?? ''; } catch { /* optional */ }
  const snapshots = opts.snapshots ?? 'auto';        // 'auto' = Indic text that has no /ActualText, 'always', 'never'

  let pagesActual = 0;
  let fontsSeen = null;
  const raw = [];
  const sectionBars = [];
  const warnings = [];
  let header = null;
  const headerAcc = [];
  let qTextXs = [];
  let prevQuestion = null;

  for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
    if (signal?.aborted) throw new DOMException('Import cancelled', 'AbortError');
    onProgress?.({ page: pageNo, pages: doc.numPages, questions: raw.length });
    const page = await doc.getPage(pageNo);
    const P = await readPage(page, lib, pageNo, readActual, fontInfo);
    P.sections.forEach((s) => sectionBars.push({ page: pageNo, y: s.y, name: s.name }));

    // an info box at the very top of the page belongs to the last question of the previous page (box split by a page break)
    const firstQ = P.qLabels[0]?.y ?? Infinity;
    for (const g of P.infoGroups.filter((g) => g.y < firstQ - 2)) {
      if (prevQuestion && !prevQuestion.info.chosen) {
        const extra = parseInfo(g.lines);
        prevQuestion.info = { ...prevQuestion.info, ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v && !(Array.isArray(v) && !v.length))) };
      }
    }
    if (!header) headerAcc.push(...P.headerLines.filter((l) => l.y < (P.qLabels[0]?.y ?? Infinity) - 10));
    if (P.qLabels.length && !header) header = headerAcc;
    if (!P.qLabels.length) { page.cleanup(); continue; }

    pagesActual += P.actualTextUsed;
    if (opts.debug) (fontsSeen ??= []).push(...P.fontsSeen);
    const trusted = P.actualTextUsed > 0;      // text came from /ActualText: exact, no picture needed
    const wantSnap = (indic) => snapshots === 'always' || (snapshots === 'auto' && !trusted && indic);
    const R = await rasterizePage(page, scale);
    const pictures = await readImageRects(page, lib, P.runs);
    // soft masks: every piece of text + the tick/cross icon cells
    const soft = P.allRuns.map((r) => box(r, 1.15, 0.4));
    const optLabelsByBlock = [];

    // ---------- locate blocks -------------------------------------------------------------------
    const blocks = [];
    let prevBottom = 0;
    for (let k = 0; k < P.qLabels.length; k++) {
      const q = P.qLabels[k];
      const nextY = P.qLabels[k + 1]?.y ?? Infinity;
      let blockEnd = Number.isFinite(nextY) ? nextY - 1.15 * q.fs - 2.5 : R.pageH - 6;
      const ans = P.lines.map((l) => l.segs[0]).find((s) => s && s.text.trim() === 'Ans' && s.x < P.pageW * 0.3 && s.y > q.y && s.y < nextY);
      // "Comprehension: … SubQuestion No : 87" printed above the NEXT label is not part of this question's last option
      const nextPre = ans && P.lines.find((l) => l.y > ans.y && l.y < nextY && /^(Comprehension\b|Sub\s*Question\s*No)/i.test(l.text));
      if (nextPre) blockEnd = Math.min(blockEnd, nextPre.y - 1.15 * nextPre.fs - 2);
      if (!ans) { warnings.push(`Q.${q.num}: "Ans" row not found on page ${pageNo} — skipped (question may continue on the next page)`); continue; }
      // option labels: first segment after the Ans label column, consecutive A,B,C… or 1,2,3…
      const cand = P.lines
        .filter((l) => l.y >= ans.y - 3 && l.y < blockEnd)
        .map((l) => l.segs.find((s) => s.x > ans.x2 + 3 && OPT_LABEL.test(s.text)))
        .filter(Boolean)
        .sort((a, b) => a.y - b.y);
      let style = null;
      const labels = [];
      for (const s of cand) {
        const t = s.text.match(OPT_LABEL)[1];
        const idx = /\d/.test(t) ? +t - 1 : t.toUpperCase().charCodeAt(0) - 65;
        const sty = /\d/.test(t) ? 'num' : 'alpha';
        if (labels.length === 0 && idx !== 0) continue;
        if (labels.length && (idx !== labels.length || sty !== style)) continue;
        style = sty; labels.push(s);
      }
      blocks.push({ q, ans, labels, style, blockEnd, k });
    }
    for (const b of blocks) for (const lab of b.labels) soft.push({ x0: lab.x - 25, x1: lab.x - 0.6, y0: lab.y - 14, y1: lab.y + 9 });
    buildInk(R, P.hard, soft);

    // ---------- per block ----------------------------------------------------------------------
    for (const b of blocks) {
      const { q, ans, labels, blockEnd } = b;
      const flags = [];
      const info = (() => { const g = P.infoGroups.find((g) => g.y >= q.y - 2 && g.y < (P.qLabels[b.k + 1]?.y ?? Infinity)); return g ? parseInfo(g.lines) : {}; })();

      // question text start column: first segment after the label on its line (else learned from other questions)
      const afterLabel = q.line.segs.find((s) => s.x > q.x2 + 1);
      if (afterLabel) qTextXs.push(afterLabel.x);
      const qTextX = afterLabel?.x ?? median(qTextXs) ?? q.x2 + 1.2 * q.fs;
      const optX = labels.length ? Math.min(...labels.map((l) => l.x)) : qTextX;
      const iconLeftX = labels.length ? Math.min(...labels.map((l) => l.x - 25)) : optX;
      const optColX = Math.min(optX, qTextX, iconLeftX); // wrapped option lines return to the cell's left margin

      // right limit: a tall dark vertical rule (page frame) if there is one, else the page margin
      // It has to run from the question number down to the last option: a shorter rule (mirror line "MN", table or figure
      // border) is part of a picture, and cutting there would chop off the right side of the question and options
      const lowest = labels.length ? Math.max(...labels.map((l) => l.y)) : ans.y;
      const frameX = frameColumn(R, R.dark, optX + 40, R.pageW - 2, q.y, lowest, 0.9);
      const rightEdge = (frameX ?? R.pageW - 10) - 1;

      // ---- comprehension passage printed above the label ("Comprehension: …" + "SubQuestion No : 66") --------
      let passageLines = null, passageImages = [];
      {
        const prevInfo = P.infoGroups.filter((g) => g.y < q.y - 2 && g.y >= (P.qLabels[b.k - 1]?.y ?? -1)).pop();
        const prevEnd = Math.max(prevBottom, prevInfo ? prevInfo.rect.y1 : 0, 0);
        const pre = P.lines.filter((l) => l.y > prevEnd + 1 && l.y < q.y - 2);
        const compI = pre.findIndex((l) => /^Comprehension\b/i.test(l.text));
        const subI = pre.findIndex((l) => /^Sub\s*Question\s*No/i.test(l.text));
        if (compI >= 0) {
          const start = pre[compI], endY = subI >= 0 ? pre[subI].y - 0.5 : q.y - 2;
          passageLines = pre.filter((l) => l.y >= start.y - 0.5 && l.y < endY);
          const reg = { x0: Math.max(0, start.segs[0].x - 1.5), x1: rightEdge, y0: start.y - 1.15 * start.fs - 1.5, y1: (subI >= 0 ? pre[subI].y - 1.15 * pre[subI].fs : q.y - 1.15 * q.fs) - 0.5 };
          const pr = passageLines.flatMap((l) => l.segs.flatMap((sg) => sg.runs));
          const pInk = inkBBox(R, R.resid, reg);
          if (pInk) passageImages.push(await cropToBlob(R, pInk, { pad: 3, clip: reg, avoid: pr.map((r) => box(r, 1.0, 0.3)) }));
        }
      }

      // ---- option rows from the ink profile of the option column ----------------------------------
      let qTop = q.y - 1.15 * q.fs - 1.5;
      {
        const up = { x0: Math.max(0, qTextX - 1.5), x1: rightEdge, y0: Math.max(prevBottom + 0.5, q.y - 26), y1: qTop + 0.5 };
        if (up.y1 - up.y0 > 2) {
          const prof = rowProfile(R, R.dark, up);
          const bs = bandsOf(prof, 1).filter((bd) => !isRuleBand(prof, bd));
          for (let i = bs.length - 1; i >= 0 && qTop - bs[i].y1 <= 1.6; i--) qTop = Math.min(qTop, bs[i].y0 - 0.5);
        }
      }
      const qTextSegs = P.lines.filter((l) => l.y > q.y - 3 && l.y < (labels[0]?.y ?? ans.y) - 3).flatMap((l) => l.segs).filter((s) => s !== q && s.x > q.x2 + 0.5);
      const ext = labels.map(() => null);
      let firstOptTop = blockEnd;
      if (labels.length) {
        const region = { x0: optColX - 1, x1: rightEdge, y0: ans.y - 1.15 * ans.fs - 12, y1: blockEnd };
        const iconCells = labels.map((l) => ({ x0: l.x - 25, x1: l.x - 0.6, y0: l.y - 14, y1: l.y + 9 }));
        const prof = rowProfile(R, R.dark, region, [...qTextSegs.map((s) => box(s, 1.15, 0.4)), ...iconCells]);
        const bands = bandsOf(prof, 1).filter((bd) => !isRuleBand(prof, bd));
        const take = (j, y0, y1) => { ext[j] = ext[j] ? { y0: Math.min(ext[j].y0, y0), y1: Math.max(ext[j].y1, y1) } : { y0, y1 }; };
        const loose = [];
        for (const band of bands) {
          const inB = labels.map((l, j) => [l.y, j]).filter(([y]) => y >= band.y0 - 1.5 && y <= band.y1 + 1.5).map(([, j]) => j);
          if (!inB.length) { loose.push(band); continue; }          // wrapped line, numerator above a fraction, stray border …
          let from = band.y0;
          for (let t = 0; t < inB.length - 1; t++) {               // two labels in one band (rows touch) → cut at the quietest row
            const cut = quietestRow(prof, labels[inB[t]].y + 1, labels[inB[t + 1]].y - 1);
            take(inB[t], from, cut); from = cut;
          }
          take(inB[inB.length - 1], from, band.y1);
        }
        // A loose band belongs to the nearest option only if it is about one line-gap away AND of the right kind:
        // text may only continue an option downwards (wrapped line); a picture only joins an option that is itself a picture
        // (numerator above a fraction). Anything else (a question's own formula image, a stray border) is not option content.
        const optBox = ext.map((e) => (e ? inkBBox(R, R.resid, { x0: optX - 1, x1: rightEdge, y0: e.y0, y1: e.y1 }) : null));
        const optGraphic = optBox.map(Boolean);
        const lastBase = labels.map((l) => l.y);
        for (const band of loose) {
          const onTextLines = P.lines.filter((l) => l.y >= band.y0 - 1 && l.y <= band.y1 + 3 && l.segs.some((sg) => sg.x2 > optColX && sg.x < rightEdge));
          if (onTextLines.length) {
            // a wrapped text line continues the nearest option above it (measured by baselines, so tall marks don't matter)
            const yb = Math.max(...onTextLines.map((l) => l.y));
            let best = -1;
            labels.forEach((l, j) => { if (l.y < yb && ext[j] && (best < 0 || lastBase[j] > lastBase[best])) best = j; });
            if (best >= 0 && yb - lastBase[best] <= 2.0 * ans.fs) { take(best, band.y0, band.y1); lastBase[best] = yb; }
            continue;
          }
          const bb = inkBBox(R, R.resid, { x0: optX - 1, x1: rightEdge, y0: band.y0, y1: band.y1 });
          if (!bb) continue;
          let best = -1, bestGap = Infinity;
          ext.forEach((e, j) => {
            if (!e || !optGraphic[j] || bb.x0 < optBox[j].x0 - 4 || bb.x1 > optBox[j].x1 + 4) return;
            const gap = band.y1 < e.y0 ? e.y0 - band.y1 : band.y0 > e.y1 ? band.y0 - e.y1 : 0;
            if (gap < bestGap) { bestGap = gap; best = j; }
          });
          if (best >= 0 && bestGap <= 0.8 * ans.fs) take(best, band.y0, band.y1);
        }
        // a picture printed beside an option label (label at its middle or its bottom line) is that option, in full
        labels.forEach((l, j) => {
          const own = unionRect(...pictures.filter((b) => b.x0 > l.x && l.y - 3 >= b.y0 && l.y - 3 <= b.y1 + 4));
          l.picture = own;
          if (own) ext[j] = { y0: Math.min(own.y0, l.y - 1.15 * l.fs), y1: Math.max(own.y1, l.y + 0.4 * l.fs) };
        });
        for (let j = 0; j < labels.length; j++) {
  if (!ext[j]) {
    ext[j] = {
      y0: labels[j].y - 1.15 * labels[j].fs,
      y1: labels[j].y + 0.4 * labels[j].fs,
    };
  }
  const nextLabelY = j + 1 < labels.length ? labels[j + 1].y - 1.15 * labels[j + 1].fs : blockEnd;
  const optTextLines = P.lines.filter(
    (l) =>
      l.y >= labels[j].y - 0.5 &&
      l.y < nextLabelY &&
      l.segs.some((sg) => sg.x2 > optColX && sg.x < rightEdge && sg.text.trim() !== 'Ans')
  );
  if (optTextLines.length) {
    const lastLine = optTextLines[optTextLines.length - 1];
    ext[j].y1 = Math.max(ext[j].y1, lastLine.y + 0.4 * lastLine.fs);
  }
}
firstOptTop = ext[0].y0;
      } else flags.push('options-not-found');

      // ---- question ------------------------------------------------------------------------------
      const qBottom = Math.max(qTop + 4, firstOptTop - 0.3);
      const qRegion = { x0: Math.max(0, qTextX - 1.5), x1: rightEdge, y0: qTop, y1: qBottom };
      const qSegs = P.lines.filter((l) => l.y > q.y - 3 && l.y < qBottom).flatMap((l) => l.segs).filter((s) => s !== q && s.x > q.x2 + 0.5 && s.x < rightEdge);
      const qRuns = qSegs.flatMap((s) => s.runs);
      const qLines = buildLines(qRuns);
      const images = [];
      const figures = [];
      const qInk = inkBBox(R, R.resid, qRegion);     // still used by the whole-question snapshot below
      // every picture in the question is cropped on its own and remembers its place between the text lines
      for (const f of await cropQuestionFigures(R, qRegion, qLines, imagesBetween(pictures, qRegion.y0, qRegion.y1))) {
        f.index = images.length;
        images.push(f.image);
        figures.push(f);
        // A picture that shares a line with words is cropped together with them (`f.mixed`). That is how the page is
        // printed, not a defect, so it is not flagged for review.
      }

      // ---- options -------------------------------------------------------------------------------
      const options = [];
      for (let j = 0; j < labels.length; j++) {
        const lab = labels[j], { y0, y1 } = ext[j];
        const rowRuns = P.lines.filter((l) => l.y >= y0 - 0.5 && l.y <= y1 + 0.35 * l.fs).flatMap((l) => l.segs).filter((s) => s.x >= optColX - 2 && s.x < rightEdge).flatMap((s) => s.runs);
        const rowLines = buildLines(rowRuns);
        const text = linesToText(rowLines, -Infinity).replace(OPT_LABEL, '').trim();
        // formatted version (null when plain); the "1." label is dropped from its start just like from the text
        const html = linesToHtml(rowLines, -Infinity)?.replace(OPT_LABEL, '').trim() || null;
        const region = { x0: lab.x, x1: rightEdge, y0: y0 - 0.5, y1: y1 + 0.5 };
        const ink = unionRect(inkBBox(R, R.resid, region), lab.picture);
        const image = ink ? await cropToBlob(R, ink, { pad: 2, clip: region, avoid: rowRuns.map((r) => box(r, 1.0, 0.3)) }) : null;
        const icon = colourCensus(R, { x0: lab.x - 24, x1: lab.x - 0.6, y0: lab.y - 12, y1: lab.y + 7 });
        const greenMark = rowRuns.some((r) => isGreen(r.color)) || (icon.green >= 50 && icon.green > icon.red);
        const wrong = rowRuns.some((r) => isRed(r.color)) || icon.red >= 50;
        const textGreen = rowRuns.some((r) => isGreen(r.color)), textRed = rowRuns.some((r) => isRed(r.color));
        const iconGreen = icon.green >= 50 && icon.green > icon.red, iconRed = icon.red >= 50;
        let snapshot = null;
        if (wantSnap(hasIndic(text))) {
          const bs = rowRuns.map((r) => box(r, 1.0, 0.35));
          const labRun = rowRuns.find((r) => Math.abs(r.y - lab.y) < 2 && r.x >= lab.x - 1 && OPT_LABEL.test(r.text));
          const white = [{ x0: lab.x - 25, x1: lab.x - 0.6, y0: lab.y - 9, y1: lab.y + 2.2 }];          // tick / cross icon
          if (labRun) {                                                                                  // the "1." label itself
            const n = labRun.text.match(OPT_LABEL)[0].length;
            white.push({ x0: labRun.x - 0.5, x1: labRun.x + labRun.adv.slice(0, n).reduce((a, c) => a + c, 0) + 0.5, y0: lab.y - 1.2 * lab.fs, y1: lab.y + 0.5 * lab.fs });
          }
          if (bs.length) {
            const rect = { x0: Math.min(...bs.map((x) => x.x0), ink?.x0 ?? 1e9), y0: Math.min(...bs.map((x) => x.y0), ink?.y0 ?? 1e9), x1: Math.max(...bs.map((x) => x.x1), ink?.x1 ?? 0), y1: Math.max(...bs.map((x) => x.y1), ink?.y1 ?? 0) };
            snapshot = await cropToBlob(R, rect, { pad: 1, clip: { x0: optColX - 1, x1: rightEdge, y0: y0 - 1, y1: y1 + 4 }, whiteout: white });
          }
        }
        options.push({ label: String.fromCharCode(65 + j), text, html, image, snapshot, isCorrect: greenMark, _wrong: wrong, _icon: icon, _iconDisagrees: (textGreen && iconRed) || (textRed && iconGreen) });
      }

      let qSnapshot = null;
      if (wantSnap(qSegs.some((s) => hasIndic(s.text)))) {
        const bs = qRuns.map((r) => box(r, 1.0, 0.3));
        if (bs.length) qSnapshot = await cropToBlob(R, { x0: Math.min(...bs.map((x) => x.x0)), y0: Math.min(...bs.map((x) => x.y0), qInk?.y0 ?? 1e9), x1: Math.max(...bs.map((x) => x.x1), qInk?.x1 ?? 0), y1: Math.max(...bs.map((x) => x.y1), qInk?.y1 ?? 0) }, { pad: 1, clip: qRegion });
      }

      prevBottom = ext.length ? Math.max(...ext.filter(Boolean).map((e) => e.y1), 0) : qBottom;
      const entry = { number: q.num, pageNo, y: q.y, qLines, figures, passageLines, passageImages, images, snapshot: qSnapshot, options, info, flags, optionStyle: b.style };
      if (opts.debug) entry.debug = { hard: P.hard.map((h) => [h.x0, h.y0, h.x1, h.y1].map((v) => +v.toFixed(1))), lines: P.lines.filter((l) => l.y > q.y - 3 && l.y < blockEnd).map((l) => [+l.y.toFixed(1), l.segs.map((sg) => [sg.text.slice(0, 10), +sg.x.toFixed(1)])]), icons: options.map((o) => o._icon), labx: labels.map((l) => +l.x.toFixed(1)), q: [q.x, q.y], qTextX, optX, frameX, rightEdge, qRegion, qInk, qBottom, firstOptTop, ext, optInk: options.map((o) => !!o.image) };
      raw.push(entry);
      prevQuestion = entry;
    }
    releaseRaster(R);
    page.cleanup();
  }

  // ---------- assemble -----------------------------------------------------------------------------
  const rightLimit = Math.max(...raw.flatMap((r) => r.qLines.filter((l) => !l.isTable).map((l) => l.x2)), 0);
  const passageLimit = Math.max(...raw.flatMap((r) => buildLines((r.passageLines ?? []).flatMap((l) => l.segs.flatMap((sg) => sg.runs))).filter((l) => !l.isTable).map((l) => l.x2)), 0);
  sectionBars.sort((a, b) => a.page - b.page || a.y - b.y);
  const meta = parseHeader(header ?? []);
  // text read from /ActualText is already logical; otherwise repair glyph-order text (Skia / older PDFs)
  const fromActualText = raw.length > 0 && pagesActual > 0;
  const rawSample = raw.flatMap((r) => [...(r.qLines || []).map((l) => l.text), ...r.options.map((o) => o.text)]).join('\n');
  const indicVisual = opts.indicVisualOrder ?? (!fromActualText && (/skia/i.test(producer) || looksVisualOrder(rawSample)));
  const fix = (t) => (indicVisual ? fixGujaratiVisualOrder(t) : t);
  const fixHtml = (h) => (indicVisual ? h.replace(/(^|>)([^<]+)/g, (m, a, t) => a + fix(t)) : h);

  // shared passages (comprehension sets): identical passage → one entry, referenced by passageId
  const passages = [];
  const passageOf = (r) => {
    if (!r.passageLines) return null;
    const lines = buildLines(r.passageLines.flatMap((l) => l.segs.flatMap((sg) => sg.runs)));
    const text = fix(linesToText(lines, passageLimit)).replace(/^Comprehension\s*:?\s*/i, '').trim();
    const key = text.replace(/\s+/g, ' ') + '|' + r.passageImages.map((i) => `${i.width}x${i.height}`).join(',');
    let p = passages.find((x) => x.key === key);
    if (!p) { p = { id: `p${passages.length + 1}`, key, text, images: r.passageImages }; passages.push(p); }
    return p;
  };

  const questions = raw.map((r, idx) => {
    const pas = passageOf(r);
    const correct = r.options.filter((o) => o.isCorrect);
    const flags = [...r.flags];
    const text = fix(linesToText(r.qLines, rightLimit));
    // [[QUESTION_IMAGE_n]] tokens index into `images`; with a whole-question snapshot the picture is shown instead of the html
    const html = linesToHtml(r.qLines, rightLimit, fix, r.snapshot ? [] : r.figures);
    if (!text && !r.images.length && !r.snapshot) flags.push('empty-question');
    if (r.options.length && r.options.length < 2) flags.push('options-not-found');
    if (r.options.length && correct.length === 0) flags.push('no-correct-marked');
    if (correct.length > 1) flags.push('multiple-correct-marked');
    r.options.forEach((o) => { if (!o.text && !o.image && !o.snapshot) flags.push(`empty-option-${o.label}`); });
    if (r.options.some((o) => o._iconDisagrees)) flags.push('tick-colour-mismatch');
    if (/[\u0000-\u0008\ufffd]/.test(text)) flags.push('text-has-bad-characters');
    const bar = [...sectionBars].reverse().find((s) => s.page < r.pageNo || (s.page === r.pageNo && s.y < r.y));
    const choice = chosenToLabel(r.info.chosen);
    return {
      id: `q${idx + 1}`,
      ...(r.debug ? { debug: r.debug } : {}),
      number: r.number,
      section: bar?.name ?? meta.subject ?? null,
      type: r.info.type ?? 'MCQ',
      sourceId: r.info.questionId ?? null,
      passage: pas ? pas.text : null,
      passageId: pas ? pas.id : null,
      text,
      html,
      images: r.images,
      snapshot: r.snapshot,
      options: r.options.map(({ label, text: t, html: h, image, snapshot, isCorrect }, j) => ({ label, text: fix(t), html: h ? fixHtml(h) : null, image, snapshot, isCorrect, sourceId: r.info.optionIds?.[j] ?? null })),
      correct: correct.length === 1 ? correct[0].label : null,
      candidateChoice: choice,
      status: r.info.status ?? null,
      flags,
    };
  });
  if (!passages.length) factorOutPassages(questions);   // fallback: identical long openings

  const sections = [];
  for (const q of questions) {
    let s = sections[sections.length - 1];
    if (!s || s.name !== q.section) { s = { name: q.section, startQuestion: q.number, questionCount: 0 }; sections.push(s); }
    s.questionCount++;
  }

  return {
    schemaVersion: 2,
    source: { fileName, pageCount: doc.numPages, extractedAt: new Date().toISOString(), extractorVersion: EXTRACTOR_VERSION, ...(opts.debug ? { fonts: fontsSeen ?? [] } : {}) },
    title: [meta.examName || meta.subject, meta.testDate, meta.testTime].filter(Boolean).join(' · ') || fileName || 'Imported paper',
    meta,
    sections,
    passages: passages.map(({ id, text, images }) => ({ id, text, images })),
    questions,
    warnings,
  };
}
