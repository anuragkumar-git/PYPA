/**
 * parsePaper.js — pure helpers (no DOM, no pdf.js): turn text runs into lines / text / metadata.
 */

export const hasIndic = (t) => /[\u0900-\u0DFF]/.test(t);
export const isWhite = (c) => c[0] >= 250 && c[1] >= 250 && c[2] >= 250;
export const isGreen = (c) => c[1] > c[0] + 40 && c[1] > c[2] + 40;
export const isRed = (c) => c[0] > c[1] + 80 && c[0] > c[2] + 80;

const SUP_MAP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ' };
const SUB_MAP = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎', a: 'ₐ', e: 'ₑ', o: 'ₒ', x: 'ₓ', h: 'ₕ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', p: 'ₚ', s: 'ₛ', t: 'ₜ' };
const toSub = (t) => ([...t].every((ch) => SUB_MAP[ch]) ? [...t].map((ch) => SUB_MAP[ch]).join('') : `_(${t})`);
const ORDINAL = /^(st|nd|rd|th)$/i;
const toSup = (t) => (ORDINAL.test(t.trim()) ? t : [...t].every((ch) => SUP_MAP[ch]) ? [...t].map((ch) => SUP_MAP[ch]).join('') : `^(${t})`);

/** White text is invisible tracking junk, except the white-on-grey "Section : …" bar. Splits the two apart. */
export function splitHiddenText(runs) {
  const visible = [], white = [];
  for (const r of runs) (isWhite(r.color) ? white : visible).push(r);
  white.sort((a, b) => a.y - b.y || a.x - b.x);
  const bars = [];
  let cur = null;
  for (const r of white) {
    if (cur && Math.abs(r.y - cur.y) < 2) cur.parts.push(r);
    else { cur = { y: r.y, parts: [r] }; bars.push(cur); }
  }
  const sections = bars
    .map((b) => ({ y: b.y, text: b.parts.sort((p, q) => p.x - q.x).map((p) => p.text).join('').replace(/\s+/g, ' ').trim() }))
    .filter((b) => /^Section\s*:/i.test(b.text))
    .map((b) => ({ y: b.y, name: b.text.replace(/^Section\s*:\s*/i, '').trim() }));
  return { visible, sections };
}

/** Group runs into visual lines (handles superscripts and table-cell gaps). */
export function buildLines(runs) {
  if (!runs.length) return [];
  const sizes = runs.map((r) => r.fs).sort((a, b) => a - b);
  const dom = sizes[Math.floor(sizes.length / 2)];
  const normal = runs.filter((r) => r.fs >= dom * 0.9).sort((a, b) => a.y - b.y || a.x - b.x);
  const small = runs.filter((r) => r.fs < dom * 0.9);
  const lines = [];
  for (const r of normal) {
    const l = lines.find((ln) => Math.abs(ln.y - r.y) < Math.max(2, 0.3 * r.fs));
    if (l) l.runs.push(r); else lines.push({ y: r.y, fs: r.fs, runs: [r] });
  }
  for (const r of small) {
    const minX = (ln) => Math.min(...ln.runs.map((q) => q.x));
    // fallback for scripts the page-level pass (pdfRuns.markScripts) could not place: raised and smaller than the line
    const cands = lines.filter((ln) => ln.y - r.y > 0.12 * ln.fs && ln.y - r.y < 0.9 * ln.fs && r.x >= minX(ln) - 2);
    const sup = cands.sort((p, q) => Math.abs(p.y - r.y) - Math.abs(q.y - r.y))[0];
    if (sup && r.text.trim()) { sup.runs.push({ ...r, sup: true, script: 'sup' }); continue; }
    const same = lines.find((ln) => Math.abs(ln.y - r.y) <= Math.max(0.12 * ln.fs, 0.8));
    if (same) same.runs.push(r); else lines.push({ y: r.y, fs: r.fs, runs: [r] });
  }
  // bold / italic only count as emphasis when they differ from the block's own weight (a response sheet prints the whole
  // question in bold, an answer key prints it regular; only the odd word out is emphasis)
  const visible = runs.filter((r) => r.text.trim());
  const weight = (key) => visible.reduce((n, r) => n + (r[key] ? r.text.replace(/\s/g, '').length : 0), 0);
  const total = visible.reduce((n, r) => n + r.text.replace(/\s/g, '').length, 0) || 1;
  const baseBold = weight('bold') * 2 >= total, baseItalic = weight('italic') * 2 >= total;
  for (const ln of lines) {
    ln.runs.sort((a, b) => a.x - b.x);
    let text = '', prev = null;
    const pieces = [];
    const addGap = (g) => { text += g; pieces.push({ t: g }); };
    for (const r of ln.runs) {
      const script = r.script || (r.sup ? 'sup' : null);
      const piece = script === 'sup' ? toSup(r.text) : script === 'sub' ? toSub(r.text) : r.text;
      if (prev) {
        const gap = r.x - prev.x2;
        if (gap > 0.9 * ln.fs && !/\s$/.test(text) && !hasIndic(piece) && !hasIndic(text)) addGap(' | ');
        else if (gap > 0.2 * ln.fs && !/\s$/.test(text) && !/^\s/.test(piece)) addGap(' ');
      }
      text += piece;
      const b = Boolean(r.bold) !== baseBold && Boolean(r.bold), i = Boolean(r.italic) !== baseItalic && Boolean(r.italic);
      if (r.ul) {                                       // split the run where the underline starts / stops
        let k = 0;
        while (k < r.chars.length) {
          let e = k; while (e < r.chars.length && r.ul[e] === r.ul[k]) e++;
          pieces.push({ t: r.chars.slice(k, e).join(''), u: r.ul[k], b, i, s: script });
          k = e;
        }
      } else pieces.push({ t: r.text, b, i, s: script });
      prev = r;
    }
    const body = ln.runs.filter((r) => !r.sup);
    ln.text = text.replace(/[ \t\u00a0]+/g, ' ').trim();
    ln.pieces = normPieces(pieces);
    ln.rich = ln.pieces.some((p) => p.u || p.b || p.i || p.s);
    ln.html = piecesToHtml(ln.pieces);
    ln.x0 = Math.min(...body.map((r) => r.x));
    ln.x2 = Math.max(...body.map((r) => r.x2));
    ln.isTable = ln.text.includes(' | ');
    ln.firstWordW = firstWordWidth(body);
  }
  return lines.sort((a, b) => a.y - b.y);
}

const escHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Merge neighbours with the same formatting, collapse whitespace across piece boundaries, trim the line. */
function normPieces(pieces) {
  // a blank between two underlined / bold / italic pieces belongs to the same emphasis (one continuous underline, not one per word)
  const inherit = pieces.map((p, k) => {
    if (p.br || p.img != null || p.t.trim() || k === 0 || k === pieces.length - 1) return p;
    const a = pieces[k - 1], b = pieces[k + 1];
    return { ...p, u: a.u && b.u, b: a.b && b.b, i: a.i && b.i };
  });
  const out = [];
  let lastSpace = true;                                  // start of line: leading blanks are dropped
  for (const p of inherit) {
    if (p.br || p.img != null) {                          // line break / figure token: nothing merges across them
      const prevP = out[out.length - 1];
      if (prevP && !prevP.br && prevP.img == null) prevP.t = prevP.t.replace(/ +$/, '');
      out.push(p.br ? { t: '', br: true } : { t: '', img: p.img });
      lastSpace = true; continue;
    }
    let t = p.t.replace(/[ \t\u00a0]+/g, ' ');
    if (lastSpace && t.startsWith(' ')) t = t.slice(1);
    if (!t) continue;
    lastSpace = t.endsWith(' ');
    const q = out[out.length - 1];
    if (q && !q.br && q.img == null && !!q.u === !!p.u && !!q.b === !!p.b && !!q.i === !!p.i && (q.s || null) === (p.s || null)) q.t += t;
    else out.push({ ...p, t });
  }
  const last = out[out.length - 1];
  if (last && !last.br && last.img == null) last.t = last.t.replace(/ +$/, '');
  return out.filter((p) => p.t || p.br || p.img != null);
}

function piecesToHtml(pieces) {
  return pieces
    .map((p) => {
      if (p.br) return '<br>';
      // a figure sits in its own block, so the picture is always on a line of its own between the paragraphs
      if (p.img != null) return `<div>[[QUESTION_IMAGE_${p.img}]]</div>`;
      let h = escHtml(p.t);
      if (p.u && h.trim()) h = `<u>${h}</u>`;
      if (p.i) h = `<i>${h}</i>`;
      if (p.b) h = `<b>${h}</b>`;
      if (p.s === 'sup') h = `<sup>${h}</sup>`;
      else if (p.s === 'sub') h = `<sub>${h}</sub>`;
      return h;
    })
    .join('');
}

function firstWordWidth(runs) {
  let w = 0, started = false, prevEnd = null;
  for (const r of runs) {
    if (started && prevEnd !== null && r.x - prevEnd > 0.2 * r.fs) break;
    for (let i = 0; i < r.chars.length; i++) {
      const ch = r.chars[i];
      if (/\s/.test(ch)) { if (started) return w; continue; }
      started = true; w += r.adv[i];
    }
    prevEnd = r.x2;
  }
  return w;
}

/**
 * Join lines. Lines that were only wrapped by the page layout are merged with a space; real line breaks
 * (statements, number series, blank lines) are kept. A break is "soft" when the next word would have fitted
 * on the current line, i.e. the line stopped short on purpose.
 */
export function linesToText(lines, rightLimit) {
  let out = '';
  lines.forEach((ln, i) => {
    out += ln.text;
    const next = lines[i + 1];
    if (!next) return;
    if (next.y - ln.y > 1.7 * 1.17 * ln.fs) { out += '\n\n'; return; }
    const spaceW = 0.278 * ln.fs;
    const soft = !ln.isTable && !next.isTable && ln.x2 + spaceW + next.firstWordW > rightLimit - 1;
    out += soft ? ' ' : '\n';
  });
  return out.replace(/ +\n/g, '\n').replace(/\n +/g, '\n').trim();
}

/** Default for linesToHtml's `keepCovered`. Change this one line to keep (or drop) the text under pictures everywhere. */
export const KEEP_COVERED_TEXT = 'indic';   
/*'none': the image replaces the text, as before.
'indic': only Gujarati and Hindi lines under a picture are kept (new default).
'all': every line under a picture is kept. */

/**
 * Same joining rules as linesToText, but producing html (u / b / i / sup / sub / br). Returns null when nothing in the lines
 * carries formatting and there is no figure, so plain questions stay plain.
 * `mapText` is applied to every text node (used for the Indic visual-order fix).
 *
 * `figures` = [{ index, y, pg?, covers: Line[] }] from figures.js. Each one becomes a [[QUESTION_IMAGE_<index>]] token
 * placed between the text lines by position; lines listed in `covers` are part of the picture and are left out
 * (unless `keepCovered` says to keep them: see KEEP_COVERED_TEXT).
 * Lines and figures are ordered by (pg, y) — `pg` only matters for blocks that continue over a page break.
 */
export function linesToHtml(lines, rightLimit, mapText = (t) => t, figures = [], keepCovered = KEEP_COVERED_TEXT) {
  if (!figures.length && !lines.some((l) => l.rich)) return null;
  // Lines that are part of a picture (a table's own text …) are normally left out because the picture shows them.
  // keepCovered: 'none' = leave out, 'indic' = keep when the line is Gujarati / Hindi, 'all' = keep every line.
  // A kept line stays in the html (searchable, selectable) and is placed right under its picture.
  const keep = (ln) => keepCovered === 'all' || (keepCovered === 'indic' && hasIndic(ln.text));
  const covered = new Set(figures.flatMap((f) => (f.covers || []).filter((ln) => !keep(ln))));
  const pos = (o) => (o.pg || 0) * 1e4 + (o.top ?? o.y);
  const items = [
    ...lines.filter((l) => !covered.has(l)).map((l) => ({ line: l, at: pos(l) })),
    ...figures.map((f) => ({ fig: f, at: pos(f) })),
  ].sort((a, b) => a.at - b.at);
  const all = [];
  items.forEach((it, i) => {
    if (it.fig) { all.push({ t: '', img: it.fig.index }); return; }
    const ln = it.line;
    all.push(...ln.pieces.map((p) => ({ ...p, t: mapText(p.t) })));
    const next = items[i + 1];
    if (!next || next.fig) return;                          // a figure is a block of its own: no separator needed
    const nl = next.line;
    if (nl.y - ln.y > 1.7 * 1.17 * ln.fs) { all.push({ t: '', br: true }, { t: '', br: true }); return; }
    const spaceW = 0.278 * ln.fs;
    const soft = !ln.isTable && !nl.isTable && ln.x2 + spaceW + nl.firstWordW > rightLimit - 1;
    all.push(soft ? { t: ' ' } : { t: '', br: true });      // a wrapped line continues an underline / bold run across the break
  });
  const html = piecesToHtml(normPieces(all));
  return html.replace(/^(<br>)+|(<br>)+$/g, '').trim() || null;
}

/** "Test Date | 27/03/2026" style header → metadata. */
export function parseHeader(lines) {
  // Only exam facts are kept. The sheet also carries personal data (name, roll / registration number, centre,
  // photos) which is deliberately dropped.
  const KEEP = /^(Test\s*Date|Test\s*Time|Subject|Exam|Shift|\*?\s*Note|Correct Answer|Incorrect Answer|\d\.\s)/i;
  const meta = { headerLines: lines.map((l) => l.text).filter((t) => t && KEEP.test(t)) };
  const kv = (label) => {
    const re = new RegExp(`^${label}\\s*\\|?\\s*:?\\s*(.+)$`, 'i');
    for (const t of meta.headerLines) { const m = t.match(re); if (m) return m[1].replace(/^\|\s*/, '').trim(); }
    return null;
  };
  meta.testDate = kv('Test Date');
  meta.testTime = kv('Test Time');
  meta.subject = kv('Subject');
  // The sheet opens with the exam's own name ("GSSSB CBRT Adv 378 CCE 2026") before the candidate table. Personal rows
  // (name, id, centre, photos) are still ignored.
  const texts = lines.map((l) => l.text).filter(Boolean);
  const LABEL = /^(Participant|Candidate|Test\s*(Date|Time|Center)|Subject|Roll|Registration|Application|Section\b|Q\.)/i;
  meta.examName = texts.length && !LABEL.test(texts[0]) ? texts[0] : null;
  const all = meta.headerLines.join(' ');
  const pos = all.match(/Correct Answer will carry\s+([\d.]+)\s+marks?/i);
  const neg = all.match(/Incorrect Answer will carry\s+([\d./]+)\s+Negative/i);
  const frac = (s) => (s.includes('/') ? s.split('/').reduce((a, b) => a / b) : parseFloat(s));
  meta.marking = {
    correct: pos ? parseFloat(pos[1]) : null,
    negative: neg ? +frac(neg[1]).toFixed(4) : null,
    negativeRaw: neg ? neg[1] : null,
  };
  return meta;
}

/**
 * Comprehension / data-interpretation sets repeat the same passage in front of every sub-question.
 * Find long identical openings on consecutive questions and move them to `passage`.
 */
export function factorOutPassages(questions, minChars = 160) {
  let i = 0;
  while (i < questions.length - 1) {
    const a = questions[i].text, b = questions[i + 1].text;
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n++;
    const cut = Math.max(a.lastIndexOf('\n', n - 1), a.lastIndexOf('. ', n - 1) + 1);
    if (cut >= minChars) {
      const passage = a.slice(0, cut).trim();
      let j = i;
      while (j < questions.length && questions[j].text.startsWith(passage)) {
        questions[j].passage = passage;
        questions[j].text = questions[j].text.slice(passage.length).trim();
        questions[j].html = null;                  // the formatted version is not cut in step with the text
        j++;
      }
      i = j;
    } else i++;
  }
}


/** Split a line into segments (runs that touch each other). Labels such as "Q.11" or "A. Text" are one segment. */
export function splitSegments(ln) {
  const segs = [];
  let cur = null;
  for (const r of ln.runs.filter((q) => !q.sup)) {
    // "Q.66" / "Ans" are labels: whatever follows is a new segment even when the gap is small
    const labelDone = cur && (/^Q\.?\s*\d+$/i.test(cur.text.trim()) ? !/^[\d.]/.test(r.text.trim()) : cur.text.trim() === 'Ans');
    const maxGap = cur && /^Q\.?\s*\d+$/i.test(cur.text.trim()) ? 0.18 * ln.fs : 0.85 * ln.fs;   // the digits of a label touch each other; the question text does not
    if (cur && !labelDone && r.x - cur.x2 <= maxGap) { cur.runs.push(r); cur.x2 = Math.max(cur.x2, r.x2); cur.text += r.text; }
    else { cur = { x: r.x, x2: r.x2, y: ln.y, fs: ln.fs, runs: [r], text: r.text }; segs.push(cur); }
  }
  return segs;
}

/** Browser "Print to PDF" header/footer lines: date + URL on top, URL + "3/87" at the bottom. */
export function isChromeLine(text, y, pageH) {
  const edge = y < 40 || y > pageH - 40;
  if (!edge) return false;
  return /https?:\/\/|digialm|^\d{1,2}\/\d{1,2}\/\d{2,4},\s*\d{1,2}:\d{2}|^\d+\s*\/\s*\d+$|\bwww\./i.test(text.trim());
}

export const INFO_LABEL = /^(Question\s*Type|Question\s*ID|Option\s*\d+\s*ID|Status|Chosen\s*Option)\s*:/i;

/** "Question ID : 441…", "Chosen Option : D" … lines → structured info. */
export function parseInfo(lines) {
  const info = { type: null, questionId: null, optionIds: [], status: null, chosen: null };
  const rows = lines.map((l) => ({ y: l.y, text: l.text.replace(/\s+\|\s+/g, ' ').replace(/\s+/g, ' ').trim() }));
  const statusIdx = rows.findIndex((r) => /^Status\s*:/i.test(r.text));
  const chosenIdx = rows.findIndex((r) => /^Chosen\s*Option\s*:/i.test(r.text));
  for (const r of rows) {
    let m;
    if ((m = r.text.match(/^Question\s*Type\s*:\s*(.*)$/i))) info.type = m[1].trim() || null;
    else if ((m = r.text.match(/^Question\s*ID\s*:\s*(\S+)/i))) info.questionId = m[1];
    else if ((m = r.text.match(/^Option\s*(\d+)\s*ID\s*:\s*(\S+)/i))) info.optionIds[+m[1] - 1] = m[2];
    else if ((m = r.text.match(/^Chosen\s*Option\s*:\s*(.*)$/i))) info.chosen = m[1].trim();
  }
  if (statusIdx >= 0) {   // the status can wrap onto a second line ("Not Attempted and / Marked For Review")
    const end = chosenIdx > statusIdx ? chosenIdx : rows.length;
    info.status = rows.slice(statusIdx, end).map((r) => r.text.replace(/^Status\s*:\s*/i, '')).join(' ').trim() || null;
  }
  return info;
}

/** "--", "", "None" → null; "3" → "C"; "D" → "D" */
export function chosenToLabel(raw) {
  if (!raw) return null;
  const t = raw.trim();
  if (/^\d$/.test(t)) return String.fromCharCode(64 + +t);
  if (/^[A-Ea-e]$/.test(t)) return t.toUpperCase();
  return null;
}

/**
 * Skia/Chrome writes Indic text in *visual* order: the vowel sign "િ" is emitted before its consonant and a
 * "reph" can come out as NUL. Put them back into logical (Unicode) order so the text reads correctly.
 */
export function fixIndicVisualOrder(text) {
  if (!/[\u0900-\u0DFF\u0001]/.test(text)) return text;
  const guj = '[\u0A95-\u0AB9]', dev = '[\u0915-\u0939]';
  const clusterG = `(${guj}(?:\u0ACD${guj})*)`, clusterD = `(${dev}(?:\u094D${dev})*)`;
  return text
    .replace(new RegExp(clusterG + '\u0001', 'g'), 'ર્$1')                 // reph: drawn after the cluster, belongs before it
    .replace(new RegExp(clusterD + '\u0001', 'g'), 'र्$1')
    .replace(new RegExp('\u0ABF' + clusterG, 'g'), '$1\u0ABF')            // i-matra: drawn before the cluster, belongs after it
    .replace(new RegExp('\u093F' + clusterD, 'g'), '$1\u093F')
    .replace(/\u0A82([\u0AC1\u0AC2])/g, '$1\u0A82')                      // anusvara after the lower vowel sign
    .replace(/[\u0000\u0001]/g, '');
}

