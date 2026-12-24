/**
 * extractAnswerKey.js — importer for "Question Paper Preview" ANSWER KEY pdfs (CCE / iON style).
 *
 *   const paper = await extractAnswerKey(file, { onProgress });
 *
 * Layout it understands (everything is row-wise, no "Q.n / Ans" boxes):
 *   • page-1 metadata ("Question Paper Name :", "Subject Name :", "Number of Questions :" …)
 *   • a centred section heading (→ section / subject), followed by "Maximum Instruction Time :" …
 *   • "Question Number : N  Question Id : ID" (bold)
 *   • question text, until the bold "Options :" line
 *   • one row per option:  <option id>  <tick / cross icon>  <option text>   (correct = green id and/or green tick)
 * Every question is printed TWICE with the same Question Id (English+Gujarati, English+English or Gujarati+Gujarati).
 * The two blocks are paired by Question Id and the language is detected from the script, not from the order.
 *
 * It returns the same schemaVersion-2 shape as extractPaper() (so PaperImport / toPypaQuestionBank keep working),
 * plus `question.guj = { text, images, snapshot, options:[{text,image,snapshot}] } | null` and `question.lang`.
 * Image / option / correct-answer logic is the response-sheet logic (imageCrop.js, colour of text + icon).
 */
import { readTextRuns } from './pdfRuns.js';
import { cropQuestionFigures } from './figures.js';
import { readImageRects, unionRect, imagesBetween } from './imageRects.js';
import { rasterizePage, releaseRaster, buildInk, inkBBox, rowProfile, quietestRow, frameColumn, colourCensus, cropToBlob } from './imageCrop.js';
import {
  splitHiddenText, buildLines, linesToText, linesToHtml, hasIndic, isChromeLine, isGreen, isRed, factorOutPassages,
} from './parsePaper.js';
import { toBytes } from './extractPaper.js';
import { fixGujaratiVisualOrder, looksVisualOrder } from './gujaratiFix.js';
import { createActualTextReader, readFontInfo } from './actualText.js';

const EXTRACTOR_VERSION = 3;
const QNUM = /^Question\s*Number\s*:\s*(\d+)\s*Question\s*Id\s*:\s*(\d+)/i;
const OPTS = /^Options\s*:/i;
const OPT_ID = /^\s*(\d{8,16})\s*\.?\s*/;               // ~11-13 digit option id, usually followed by "."
const MAXTIME = /^Maximum\s*Instruction\s*Time\s*:/i;
const SEC_DEFAULT = /^Is\s*Section\s*Default\s*\??\s*:/i;
const TITLE = /^Question\s*Paper\s*Preview/i;
const GUJ = /[઀-૿]/g;
// shared comprehension, printed BEFORE its questions:
//   "Question Id : N Sub Question Shuffling Allowed : …" / "Question Numbers : (81 to 85)" / passage / "Sub questions"
const PASSAGE_HEAD = /^Question\s*Id\s*:\s*(\d+)\s*(Sub\s*Question|Group\s*Comprehension)/i;
const PASSAGE_RANGE = /Question\s*Numbers\s*:\s*\(?\s*(\d+)\s*(?:to|-|–)\s*(\d+)/i;
const PASSAGE_END = /^Sub\s*questions\s*:?$/i;

const norm = (s) => s.replace(/\s*\|\s*/g, ' ').replace(/\s+/g, ' ').trim();
const median = (a) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : null; };
const inside = (b, x, y) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
// Indic scripts put marks well above and below the line, so their text boxes are taller
const box = (r, up = 1.15, down = 0.4, padX = 0.7) => {
  const ind = hasIndic(r.text);
  return { x0: r.x - padX, x1: r.x2 + padX, y0: r.y - (ind ? Math.max(up, 1.45) : up) * r.fs, y1: r.y + (ind ? Math.max(down, 0.7) : down) * r.fs };
};
const rowTop = (l) => l.y - (hasIndic(l.t) ? 1.45 : 1.15) * l.fs;

/** split a text run after its first n characters */
function cutRun(r, n) {
  const w = r.adv.slice(0, n).reduce((a, b) => a + b, 0);
  const dir = r.x2 >= r.x ? 1 : -1;
  return [
    { ...r, text: r.text.slice(0, n), chars: r.chars.slice(0, n), adv: r.adv.slice(0, n), x2: r.x + dir * w },
    { ...r, text: r.text.slice(n), chars: r.chars.slice(n), adv: r.adv.slice(n), x: r.x + dir * w },
  ];
}

/** An option row starts with its ~11-13 digit id. Returns the id, where it ends and the runs of the option text. */
function findOptionId(line) {
  const runs = line.runs.filter((r) => !r.sup).sort((a, b) => a.x - b.x);
  // works whether pdf.js hands over the id as one run ("4410…216. He is …"), one run per word, or one run per glyph
  const m = runs.map((r) => r.text).join('').match(OPT_ID);
  if (!m) return null;
  let left = m[0].length;                                   // characters that belong to "id + dot + spaces"
  const idRuns = [];
  let rest = [];
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (left <= 0) { rest = runs.slice(i); break; }
    if (r.text.length <= left) { idRuns.push(r); left -= r.text.length; continue; }
    if (r.chars.length === r.text.length) { const [a, b] = cutRun(r, left); idRuns.push(a); rest = [b, ...runs.slice(i + 1)]; }
    else { idRuns.push(r); rest = runs.slice(i + 1); }
    left = 0; break;
  }
  const ink = idRuns.filter((r) => r.text.trim());
  const textRuns = rest.filter((r) => r.text.trim());
  const first = ink[0], last = ink[ink.length - 1];
  return {
    id: m[1], x: first.x, x2: last.x2, green: isGreen(first.color), red: isRed(first.color),
    runs: rest, textX: textRuns[0]?.x ?? last.x2 + 16,
  };
}

/** tick / cross icon cell: between the id and the option text */
// (kept as tall as the icon only: option rows can be just ~13pt apart, a taller cell would read the neighbouring row's icon)
const iconCell = (id, line) => ({ x0: id.x2 + 1, x1: Math.min(id.textX - 0.4, id.x2 + 22), y0: line.y - 0.85 * line.fs - 0.5, y1: line.y + 0.2 * line.fs + 0.5 });

const escapeHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** ---------- pass A: text structure of one page (no pixels) -------------------------------------------------- */
async function readKeyPage(page, lib, pageNo, readActual, fontInfo) {
  const { width: pageW, height: pageH } = page.getViewport({ scale: 1 });
  // PDFium (Chrome / Edge "Save as PDF") keeps the correct Gujarati in /ActualText; pdf.js alone loses ligatures like બ્ર, સ્ર, શ્લ
  const actual = readActual ? await readActual(page.ref) : null;
  const allRuns = await readTextRuns(page, lib, { actual, fontInfo });
  const actualTextUsed = allRuns.actualTextUsed ?? 0;
  const raw = allRuns.filter((r) => !r.rotated);
  const { visible } = splitHiddenText(raw);
  const chrome = buildLines(visible).filter((l) => isChromeLine(l.text, l.y, pageH));       // browser header / footer
  const hard = chrome.map((l) => ({ x0: l.x0 - 2, x1: l.x2 + 2, y0: l.y - 1.2 * l.fs, y1: l.y + 0.5 * l.fs }));
  const runs = visible.filter((r) => !hard.some((h) => inside(h, (r.x + r.x2) / 2, r.y - 0.3 * r.fs)));
  const lines = buildLines(runs).map((l) => ({ ...l, t: norm(l.text), pg: pageNo })).filter((l) => l.t);
  const head = chrome.filter((l) => l.y < pageH / 2), foot = chrome.filter((l) => l.y >= pageH / 2);
  return {
    pageNo, pageW, pageH, allRuns: raw, hard, lines, items: [], actualTextUsed, fontsSeen: allRuns.fontsSeen ?? [],
    dom: median(lines.map((l) => l.fs)) ?? 10,
    topLimit: head.length ? Math.max(...head.map((l) => l.y + 0.5 * l.fs)) + 1 : 2,
    bottomLimit: foot.length ? Math.min(...foot.map((l) => l.y - 1.2 * l.fs)) - 1 : pageH - 2,
  };
}

/**
 * Walk the lines top-to-bottom with a small state machine. The state (current section / block / option) survives page
 * breaks, because answer keys break pages anywhere — inside a question, between "Options :" and the rows, inside an option.
 */
function scanPage(P, S) {
  const L = P.lines;
  for (let i = 0; i < L.length; i++) {
    const line = L[i], t = line.t, next = L[i + 1];
    const head = t.match(PASSAGE_HEAD);
    if (head) {
      S.passage = { qid: head[1], from: null, to: null, lines: [], images: [], open: true, inBody: false };
      S.passages.push(S.passage);
      S.block = null; S.opt = null; S.mode = 'passage';
      P.items.push({ kind: 'boundary', line });                  // the last option of the question above ends here
      continue;
    }
    if (S.mode === 'passage') {
      const p = S.passage, range = !p.inBody && t.match(PASSAGE_RANGE);
      if (range) { p.from = +range[1]; p.to = +range[2]; p.inBody = true; P.items.push({ kind: 'boundary', line, passageStart: p }); continue; }
      if (PASSAGE_END.test(t)) { p.open = false; S.mode = 'meta'; P.items.push({ kind: 'boundary', line }); continue; }
      if (!QNUM.test(t)) {
        if (p.inBody) { p.lines.push(line); P.items.push({ kind: 'passage', passage: p, line }); }
        else P.items.push({ kind: 'skip', line });               // "Type : NonMatrix"
        continue;
      }
      p.open = false;
    }
    if (MAXTIME.test(t) || SEC_DEFAULT.test(t)) { P.items.push({ kind: 'skip', line }); continue; }

    const centered = Math.abs((line.x0 + line.x2) / 2 - P.pageW / 2) < 0.05 * P.pageW;
    const isSection = !TITLE.test(t) && !QNUM.test(t) && ((next && MAXTIME.test(next.t)) || (centered && line.fs >= 1.12 * P.dom && S.mode !== 'question'));
    if (isSection) {
      S.section = t; S.block = null; S.opt = null; S.mode = 'meta';
      P.items.push({ kind: 'section', line });
      continue;
    }
    const m = t.match(QNUM);
    if (m) {
      const block = { num: +m[1], qid: m[2], section: S.section, pageNo: P.pageNo, y: line.y, qLines: [], options: [], images: [], figures: [], snapshots: [] };
      // sub-questions of the comprehension above; the first number outside its range ends the set
      if (S.passage && block.num >= S.passage.from && block.num <= S.passage.to) block.passage = S.passage;
      else S.passage = null;
      S.blocks.push(block); S.block = block; S.opt = null; S.mode = 'question';
      P.items.push({ kind: 'anchor', block, line });
      continue;
    }
    if (!S.block) { if (!S.blocks.length && !S.passages.length) S.header.push(t); P.items.push({ kind: 'skip', line }); continue; }
    if (OPTS.test(t)) { S.mode = 'options'; P.items.push({ kind: 'optlabel', block: S.block, line }); continue; }
    if (S.mode === 'question') { S.block.qLines.push(line); P.items.push({ kind: 'q', block: S.block, line }); continue; }

    const id = findOptionId(line);
    if (id) {
      S.opt = { id, parts: [{ pageNo: P.pageNo, runs: [...id.runs] }], crop: null };
      S.block.options.push(S.opt);
      P.items.push({ kind: 'opt', block: S.block, opt: S.opt, id, line });
    } else if (S.opt) {                                    // wrapped second line of the option above (possibly on the next page)
      let part = S.opt.parts.find((p) => p.pageNo === P.pageNo);
      if (!part) S.opt.parts.push((part = { pageNo: P.pageNo, runs: [] }));
      part.runs.push(...line.runs);
      P.items.push({ kind: 'wrap', block: S.block, opt: S.opt, line });
    } else P.items.push({ kind: 'skip', line });
  }
}

/** ---------- pass B: pixels — images, snapshots, tick colour ------------------------------------------------- */
async function cropPage(page, P, scale, snapshots, trusted = false) {
  // 'auto' = a snapshot of Indic text only when the extracted text cannot be trusted (no /ActualText); trusted text needs no picture
  const wantSnap = (hasIndicText) => snapshots === 'always' || (snapshots === 'auto' && !trusted && hasIndicText);
  const R = await rasterizePage(page, scale);
  const pictures = P.pictures;
  const soft = P.allRuns.map((r) => box(r));
  for (const it of P.items) if (it.kind === 'opt') soft.push(iconCell(it.id, it.line));
  buildInk(R, P.hard, soft);
  const frameX = frameColumn(R, R.dark, P.pageW * 0.5, R.pageW - 2, P.topLimit, P.bottomLimit, 0.6);
  const rightEdge = (frameX ?? R.pageW - 10) - 1;

  const pageProf = rowProfile(R, R.dark, { x0: 0, x1: rightEdge, y0: P.topLimit, y1: P.bottomLimit });

  // a group = the part of one block (or of one comprehension passage) that lies on this page
  const groups = [];
  // a passage that runs over a page break has no "Question Numbers" line on the following page: it starts at the top
  let passageTop = P.topLimit;
  for (const it of P.items) {
    if (it.kind === 'skip') continue;
    let g = groups[groups.length - 1];
    if (it.kind === 'section' || it.kind === 'boundary') { groups.push({ boundary: it, items: [] }); continue; }
    if (it.kind === 'passage') {
      if (!g || g.passage !== it.passage) groups.push((g = { passage: it.passage, top: passageTop, items: [] }));
    } else if (!g || g.boundary || g.block !== it.block || it.kind === 'anchor') groups.push((g = { block: it.block, items: [] }));
    g.items.push(it);
  }
  // passage groups start below their "Question Numbers" line, even when the passage is only a picture (no text lines)
  for (let gi = 0; gi < groups.length; gi++) {
    const start = groups[gi].boundary?.passageStart;
    if (!start) continue;
    const top = groups[gi].boundary.line.y + 0.5 * groups[gi].boundary.line.fs;
    if (groups[gi + 1]?.passage === start) groups[gi + 1].top = top;
    else groups.splice(gi + 1, 0, { passage: start, top, items: [] });
  }

  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    if (g.boundary) continue;
    const nextG = groups[gi + 1];
    const nextLine = nextG && (nextG.boundary ?? nextG.items[0])?.line;
    const endY = nextLine ? rowTop(nextLine) - 1.5 : P.bottomLimit;

    if (g.passage) {
      const region = { x0: 0, x1: rightEdge, y0: g.top, y1: endY };
      if (region.y1 - region.y0 > 2) {
        const lines = g.items.map((i) => i.line);
        if (lines.length) region.x0 = Math.max(0, Math.min(...lines.map((l) => l.x0)) - 1.5);
        for (const f of await cropQuestionFigures(R, region, lines, imagesBetween(pictures, region.y0, region.y1))) g.passage.images.push(f.image);
      }
      continue;
    }
    const b = g.block;
    const anchor = g.items[0].kind === 'anchor' ? g.items[0] : null;
    const optLabel = g.items.find((i) => i.kind === 'optlabel');
    const qItems = g.items.filter((i) => i.kind === 'q');
    const optItems = g.items.filter((i) => i.kind === 'opt');
    const yTop = anchor ? anchor.line.y + 0.5 * anchor.line.fs : P.topLimit;
    const firstOptTop = optItems[0] ? rowTop(optItems[0].line) - 0.3 : endY;
    // "Options :" has no tall letters: cutting any higher above it would shave the bottom edge off a figure
    const qEnd = optLabel ? optLabel.line.y - 0.8 * optLabel.line.fs : Math.min(firstOptTop, endY);

    // ---- question: text boxes are masked, so whatever ink is left in the region is a figure / formula image ------------
    if (anchor || qItems.length || optLabel) {
      const lefts = [...qItems.map((i) => i.line.x0), ...(anchor ? [anchor.line.x0] : []), ...(optLabel ? [optLabel.line.x0] : [])];
      const qRegion = { x0: Math.max(0, Math.min(...lefts) - 1.5), x1: rightEdge, y0: yTop, y1: qEnd };
      if (qRegion.y1 - qRegion.y0 > 2) {
        const qLines = qItems.map((i) => i.line), qRuns = qLines.flatMap((l) => l.runs);
        const qInk = inkBBox(R, R.resid, qRegion);     // still used by the whole-question snapshot below
        // every picture is cropped on its own and remembers its place between the text lines (tokens index into b.images)
        for (const f of await cropQuestionFigures(R, qRegion, qLines, imagesBetween(pictures, yTop, optLabel ? optLabel.line.y : qEnd))) {
          f.index = b.images.length;
          f.pg = P.pageNo;
          b.images.push(f.image);
          b.figures.push(f);
        }
        if (qRuns.length && wantSnap(qLines.some((l) => hasIndic(l.t)))) {
          // Indic marks reach far above / below the line, so cut against the neighbouring lines at the quietest ink row
          const sy0 = anchor ? quietestRow(pageProf, anchor.line.y + 1, qLines[0].y - 1) : yTop;
          const sy1 = optLabel ? quietestRow(pageProf, qLines[qLines.length - 1].y + 1, optLabel.line.y - 1) : qEnd;
          const bs = qRuns.map((r) => box(r, 1.0, 0.3));
          b.snapshots.push(await cropToBlob(R, {
            x0: Math.min(...bs.map((x) => x.x0)), y0: Math.max(sy0, Math.min(...bs.map((x) => x.y0), qInk?.y0 ?? 1e9)),
            x1: Math.max(...bs.map((x) => x.x1), qInk?.x1 ?? 0), y1: Math.min(sy1, Math.max(...bs.map((x) => x.y1), qInk?.y1 ?? 0)),
          }, { pad: 1, clip: qRegion }));
        }
      }
    }

    // ---- options: row k runs from its own top to the top of row k+1 (last row: to the end of the block) ---------------
    // rows are cut where the ink is quietest between two option baselines (same idea as the response-sheet importer):
    // text rows, wrapped rows and image-only rows that touch each other all separate correctly this way
    const rowsOf = optItems.map((it, k) => g.items.slice(g.items.indexOf(it), optItems[k + 1] ? g.items.indexOf(optItems[k + 1]) : undefined));
    // The id sits on the BOTTOM line of a picture option, so the first row does not start at the id: it starts right under
    // whatever is printed above it ("Options :", a wrapped line of the previous option) or at the top of the page
    const firstAt = optItems[0] ? g.items.indexOf(optItems[0]) : 0;
    const above = g.items.slice(0, firstAt).filter((i) => i.kind !== 'anchor').pop() ?? (anchor && firstAt ? anchor : null);
    const yStart = above ? above.line.y + 0.3 * above.line.fs : yTop;
    // every picture below yStart belongs to the first option whose id line is not above the picture's middle
    const rowBottom = (k) => Math.max(...rowsOf[k].map((r) => r.line.y + 0.6 * r.line.fs));
    const owned = optItems.map(() => []);
    for (const pic of imagesBetween(pictures, yStart - 1, endY)) {
      const k = optItems.findIndex((_, j) => (pic.y0 + pic.y1) / 2 <= rowBottom(j));
      if (k >= 0 && pic.x0 > optItems[k].id.x2) owned[k].push(pic);
    }
    const prof = optItems.length ? rowProfile(R, R.dark, { x0: Math.min(...optItems.map((i) => i.id.x)) - 1, x1: rightEdge, y0: yStart, y1: endY }, optItems.map((i) => iconCell(i.id, i.line))) : null;
    const cuts = optItems.slice(1).map((it, k) => quietestRow(prof, Math.max(...rowsOf[k].map((r) => r.line.y)) + 1, it.line.y - 1));
    for (let k = 0; k < optItems.length; k++) {
      const it = optItems[k];
      const picture = unionRect(...owned[k]);
      let y0 = k ? cuts[k - 1] : yStart, y1 = k < cuts.length ? cuts[k] : endY;
      // a cut never goes through a picture: keep the whole of our own, stay out of the neighbours'
      const prevPic = k ? unionRect(...owned[k - 1]) : null, nextPic = unionRect(...(owned[k + 1] ?? []));
      if (prevPic) y0 = Math.max(y0, prevPic.y1);
      if (nextPic) y1 = Math.min(y1, nextPic.y0);
      if (picture) { y0 = Math.min(y0, picture.y0); y1 = Math.max(y1, picture.y1); }
      const rowItems = rowsOf[k];
      const rowRuns = rowItems.flatMap((r) => (r.kind === 'opt' ? it.id.runs : r.line.runs));
      const cell = iconCell(it.id, it.line);
      const region = { x0: it.id.x - 1, x1: rightEdge, y0, y1 };
      const ink = unionRect(inkBBox(R, R.resid, region), picture);
      const image = ink ? await cropToBlob(R, ink, { pad: 2, clip: region, avoid: [...rowRuns.map((r) => box(r, 1.0, 0.3)), cell] }) : null;
      const icon = colourCensus(R, cell);
      let snapshot = null;
      if (rowRuns.length && wantSnap(rowRuns.some((r) => hasIndic(r.text)))) {
        const bs = rowRuns.map((r) => box(r, 1.0, 0.35));
        snapshot = await cropToBlob(R, {
          x0: Math.min(...bs.map((x) => x.x0), ink?.x0 ?? 1e9), y0: Math.max(y0, Math.min(...bs.map((x) => x.y0), ink?.y0 ?? 1e9)),
          x1: Math.max(...bs.map((x) => x.x1), ink?.x1 ?? 0), y1: Math.min(y1, Math.max(...bs.map((x) => x.y1), ink?.y1 ?? 0)),
        }, { pad: 1, clip: { x0: it.id.textX - 1, x1: rightEdge, y0, y1 }, whiteout: [{ x0: it.id.x - 0.5, x1: it.id.textX - 0.4, y0: it.line.y - 1.2 * it.line.fs, y1: it.line.y + 0.5 * it.line.fs }] });
      }
      const iconGreen = icon.green >= 50 && icon.green > icon.red, iconRed = icon.red >= 50;
      it.opt.crop = {
        image, snapshot,
        green: it.id.green || rowRuns.some((r) => isGreen(r.color)) || iconGreen,
        red: it.id.red || rowRuns.some((r) => isRed(r.color)) || iconRed,
        greenSrc: [it.id.green, rowRuns.some((r) => isGreen(r.color)), iconGreen],
        redSrc: [it.id.red, rowRuns.some((r) => isRed(r.color)), iconRed],
      };
    }
  }
  releaseRaster(R);
}

function parseKeyHeader(lines) {
  const kv = (label) => { for (const t of lines) { const m = t.match(new RegExp(`^${label}\\s*:\\s*(.+)$`, 'i')); if (m) return m[1].trim(); } return null; };
  const n = kv('Number of Questions');
  return {
    headerLines: lines, paperName: kv('Question Paper Name'), subject: kv('Subject Name'),
    numberOfQuestions: n && /^\d+$/.test(n) ? +n : null,
    testDate: null, testTime: null, marking: { correct: null, negative: null, negativeRaw: null },
  };
}

export async function extractAnswerKey(source, opts = {}) {
  const { scale = 3, onProgress, signal, fileName = source?.name ?? null } = opts;
  const lib = opts.pdfjsLib ?? (await import('pdfjs-dist'));
  const bytes = await toBytes(source);
  const doc = await lib.getDocument({ data: bytes.slice(), fontExtraProperties: true }).promise;       // pdf.js may detach the buffer it is given
  const readActual = opts.useActualText === false ? null : createActualTextReader(bytes);
  const fontInfo = readFontInfo(bytes);                  // bold / italic as declared in the PDF's font descriptors
  let producer = '';
  try { producer = (await doc.getMetadata())?.info?.Producer ?? ''; } catch { /* optional */ }
  const snapshots = opts.snapshots ?? 'auto';             // 'auto' = Indic text without /ActualText only, 'always', 'never'
  const aborted = () => { if (signal?.aborted) throw new DOMException('Import cancelled', 'AbortError'); };

  // ---------- pass A: structure of the whole document -------------------------------------------------------
  const S = { section: null, block: null, opt: null, mode: 'meta', blocks: [], header: [], passage: null, passages: [] };
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    aborted();
    const page = await doc.getPage(n);
    const P = await readKeyPage(page, lib, n, readActual, fontInfo);
    scanPage(P, S);
    pages.push(P);
    page.cleanup();
    onProgress?.({ page: n, pages: doc.numPages, questions: new Set(S.blocks.map((b) => b.qid)).size });
  }
  if (pages.every((P) => !P.allRuns.length)) {
    throw new Error('This PDF has no selectable text (it was probably printed with "Microsoft Print to PDF", which turns letters into outlines). Please use the original PDF or save it again with Chrome\'s "Save as PDF".');
  }
  const rephChars = opts.gujaratiRephChars ?? '\u0001';   // pass '\u0000\u0001' if your PDF writes the reph as \u0000
  // Is the Gujarati text stored in visual (glyph) order? Not only Skia/Chrome PDFs do this, so look at the text itself.
  const rawSample = S.blocks.flatMap((b) => [b.qLines.map((l) => l.text).join(' '), ...b.options.map((o) => o.parts.map((p) => p.runs.map((r) => r.text).join('')).join(' '))]).join('\n');
  // text that came from /ActualText is already in logical order: repairing it would corrupt it
  const fromActualText = pages.some((P) => P.actualTextUsed > 0);
  const visualOrder = opts.indicVisualOrder ?? (!fromActualText && (/skia/i.test(producer) || looksVisualOrder(rawSample, rephChars)));
  const fix = (t) => (visualOrder ? fixGujaratiVisualOrder(t, { rephChars }) : t);
  // ---------- pass B: images / snapshots / tick colours, page by page -------------------------------------------
  for (const P of pages) {
    aborted();
    if (!P.items.some((i) => i.block || i.passage || i.passageStart)) continue;
    const page = await doc.getPage(P.pageNo);
    P.pictures = await readImageRects(page, lib, P.allRuns.filter((r) => r.color.some((c) => c < 250)));
    await cropPage(page, P, scale, snapshots, P.actualTextUsed > 0);
    page.cleanup();
    onProgress?.({ page: P.pageNo, pages: doc.numPages, questions: new Set(S.blocks.map((b) => b.qid)).size });
  }

  // ---------- assemble one "view" (one language block) per printed block ----------------------------------------
  const rightLimit = Math.max(...S.blocks.flatMap((b) => b.qLines.filter((l) => !l.isTable).map((l) => l.x2)), 0);
  const views = S.blocks.map((b) => {
    const flags = [];
    const text = fix(linesToText(b.qLines, rightLimit));
    // null unless something is bold / underlined / sup / sub or the question has a figure; [[QUESTION_IMAGE_n]] index b.images
    const html = linesToHtml(b.qLines, rightLimit, fix, b.snapshots.length ? [] : b.figures);
    // option rows that follow the 4th one belong to a question whose header is missing (damaged / cut PDF): never let them in
    const extra = b.options.length > 4;
    const options = b.options.slice(0, 4).map((o, j) => {
      const c = o.crop ?? {};
      const t = fix(o.parts.map((p) => linesToText(buildLines(p.runs), -Infinity)).join(' ').trim());
      const optHtml = o.parts.map((p) => linesToHtml(buildLines(p.runs), -Infinity, fix)).some(Boolean)
        ? o.parts.map((p) => { const ls = buildLines(p.runs); return linesToHtml(ls, -Infinity, fix) ?? escapeHtml(linesToText(ls, -Infinity)); }).join(' ').trim()
        : null;
      // green id / green text / green tick = correct; red = wrong. If both colours show up on one row, majority wins and it is flagged.
      const g = (c.greenSrc ?? []).filter(Boolean).length, r = (c.redSrc ?? []).filter(Boolean).length;
      return { label: String.fromCharCode(65 + j), text: t, html: optHtml, image: c.image ?? null, snapshot: c.snapshot ?? null, isCorrect: g > r, sourceId: o.id.id, _mismatch: g > 0 && r > 0 };
    });
    const correct = options.filter((o) => o.isCorrect);
    if (extra) flags.push('extra-options-dropped');
    if (!text && !b.images.length && !b.snapshots.length) flags.push('empty-question');
    if (!options.length) flags.push('options-not-found');
    else if (options.length < 2) flags.push('options-not-found');
    if (options.length && !correct.length) flags.push('no-correct-marked');
    if (correct.length > 1) flags.push('multiple-correct-marked');
    options.forEach((o) => { if (!o.text && !o.image && !o.snapshot) flags.push(`empty-option-${o.label}`); });
    if (options.some((o) => o._mismatch)) flags.push('tick-colour-mismatch');
    if (/[\u0000-\u0008�]/.test(text)) flags.push('text-has-bad-characters');
    const sample = [text, ...options.map((o) => o.text)].join(' ');
    const letters = (sample.match(/\p{L}/gu) || []).length, guj = (sample.match(GUJ) || []).length;
    const lang = !letters ? 'unknown' : guj / letters >= 0.3 ? 'gu' : 'en';
    return { b, number: b.num, qid: b.qid, section: b.section, pageNo: b.pageNo, y: b.y, text, html, images: b.images, snapshot: b.snapshots[0] ?? null, extraSnapshots: b.snapshots.slice(1),
      imageHasText: b.figures.map((f) => f.covers.length > 0),        // false = a pure picture (equation, diagram), true = the crop also holds printed words / a table's text
      options, correct: correct.length === 1 ? correct[0].label : null, flags, lang, passage: b.passage ?? null };
  });

  // ---------- pair the two printings of every question (same Question Id) -----------------------------------------
  const warnings = [];
  const byId = new Map();
  for (const v of views) { const k = v.qid ?? `${v.section}#${v.number}`; if (!byId.has(k)) byId.set(k, []); byId.get(k).push(v); }
  const RANK = { en: 0, unknown: 1, gu: 2 };
  const bilingual = new Set();                              // sections in which an English block is followed by a Gujarati one
  for (const [, [a, b]] of byId) if (b && a.lang !== b.lang && (a.lang === 'gu' || b.lang === 'gu') && a.lang !== 'unknown' && b.lang !== 'unknown') bilingual.add(a.section);
  const pairOf = (a, b) => {
    if (!b) return { main: a, guj: a.lang === 'gu' ? a : null };                 // a single Gujarati block = a Gujarati-only question
    if (a.lang === b.lang) {
      if (a.lang === 'gu') return { main: a, guj: b };
      if (a.lang === 'unknown') return { main: a, guj: bilingual.has(a.section) ? b : null };
      return { main: a, guj: null };                                              // English printed twice
    }
    const [lo, hi] = RANK[a.lang] <= RANK[b.lang] ? [a, b] : [b, a];             // English first, Gujarati second — whatever the order in the file
    if (lo.lang === 'unknown' || hi.lang === 'unknown') return { main: a, guj: bilingual.has(a.section) ? b : null };
    return { main: lo, guj: hi };
  };

  // ---------- shared comprehension passages (both printings carry the same Question Id) ----------------------
  const passageText = (p) => {
    const limit = Math.max(...p.lines.map((l) => l.x2), 0);
    return fix(linesToText(p.lines, limit)).trim();
  };
  const passages = [];
  const passageByQid = new Map();
  const passageFor = (view) => {
    const src = view?.passage;
    if (!src) return null;
    let entry = passageByQid.get(src.qid);
    if (!entry) {
      // one entry per language; English is the main text when the two printings differ in language
      const prints = S.passages.filter((p) => p.qid === src.qid && (p.lines.length || p.images.length))
        .map((p) => { const text = passageText(p); const letters = (text.match(/\p{L}/gu) || []).length; return { text, images: p.images, gu: letters > 0 && (text.match(GUJ) || []).length / letters >= 0.3 }; });
      if (!prints.length) return null;
      const main = prints.find((p) => !p.gu) ?? prints[0];
      const other = prints.find((p) => p.gu !== main.gu);
      entry = { id: `p${passages.length + 1}`, text: main.text, images: main.images, guj: other ? { text: other.text, images: other.images } : null };
      passages.push(entry);
      passageByQid.set(src.qid, entry);
    }
    return entry;
  };

  const questions = [];
  for (const [, grp] of byId) {
    if (grp.length > 2) warnings.push(`Question Id ${grp[0].qid} is printed ${grp.length} times — only the first two were used`);
    const { main, guj } = pairOf(grp[0], grp[1]);
    const flags = [...main.flags];
    let options = main.options;
    let gujView = null;
    if (guj) {
      const same = guj === main;
      const gOpts = guj.options;
      gujView = {
        text: guj.text, html: guj.html, images: guj.images, imageHasText: guj.imageHasText, snapshot: guj.snapshot ?? guj.extraSnapshots[0] ?? null,
        options: options.map((o, j) => { const g = gOpts.find((x) => x.sourceId === o.sourceId) ?? gOpts[j]; return g ? { text: g.text, html: g.html, image: g.image, snapshot: g.snapshot } : { text: '', html: null, image: null, snapshot: null }; }),
      };
      if (!same) {
        for (const f of guj.flags) if (!/correct-marked$/.test(f) && !flags.includes(`guj-${f}`)) flags.push(`guj-${f}`);
        if (gOpts.length !== options.length) flags.push('language-options-count-differs');
        const mi = options.findIndex((o) => o.isCorrect), gi = gOpts.findIndex((o) => o.isCorrect);
        if (mi < 0 && gi >= 0 && guj.correct) {                                    // key only readable in the other language
          options = options.map((o, j) => ({ ...o, isCorrect: j === gi }));
          const k = flags.indexOf('no-correct-marked'); if (k >= 0) flags.splice(k, 1);
        } else if (mi >= 0 && gi >= 0 && guj.correct && mi !== gi) flags.push('language-blocks-disagree');
      }
    }
    const correct = options.filter((o) => o.isCorrect);
    const passage = passageFor(grp.find((v) => v.passage));
    if (passage?.guj && gujView) gujView.passage = passage.guj;
    questions.push({
      id: `q${questions.length + 1}`, number: main.number, section: main.section ?? null, type: 'MCQ', sourceId: main.qid,
      passage: passage?.text ?? null, passageId: passage?.id ?? null, text: main.text, html: main.html, images: main.images, imageHasText: main.imageHasText, snapshot: main.snapshot,
      options: options.map(({ label, text, html, image, snapshot, isCorrect, sourceId }) => ({ label, text, html, image, snapshot, isCorrect, sourceId })),
      correct: correct.length === 1 ? correct[0].label : null, candidateChoice: null, status: null,
      flags, lang: main.lang, guj: gujView, pageNo: main.pageNo,
    });
  }
  const meta = parseKeyHeader(S.header);
  questions.forEach((q) => { q.section = q.section ?? meta.subject ?? null; });
  factorOutPassages(questions.filter((q) => !q.passageId));      // passages repeated inside each question

  const sections = [];
  for (const q of questions) {
    let s = sections[sections.length - 1];
    if (!s || s.name !== q.section) { s = { name: q.section, startQuestion: q.number, questionCount: 0 }; sections.push(s); }
    s.questionCount++;
  }
  if (meta.numberOfQuestions && meta.numberOfQuestions !== questions.length) warnings.push(`The header says ${meta.numberOfQuestions} questions, ${questions.length} were found`);

  return {
    schemaVersion: 2,
    source: { fileName, pageCount: doc.numPages, extractedAt: new Date().toISOString(), extractorVersion: EXTRACTOR_VERSION, kind: 'answer-key', textSource: fromActualText ? 'actual-text' : visualOrder ? 'glyph-text-repaired' : 'glyph-text',
      ...(opts.debug ? { fonts: pages.flatMap((P) => P.fontsSeen) } : {}) },       // debug: bold / italic verdict per font

    title: meta.paperName || meta.subject || fileName || 'Imported answer key',
    meta, sections, passages: passages.map(({ id, text, images }) => ({ id, text, images })), questions, warnings,
  };
}
