/**
 * pdfRuns.js
 * Reads every text run of a pdf.js page together with its exact position and fill colour,
 * by walking the page's operator list with a tiny graphics/text-state interpreter.
 *
 * Why not page.getTextContent()? It merges runs and throws the colour away. We need the colour for
 *   1. green/red option text (= correct / wrong answer), and
 *   2. dropping invisible white "tracking" text that is glued onto question text.
 *
 * Coordinates returned are in PDF points with the origin at the TOP-LEFT of the page.
 */

const mul = (a, b) => [
  a[0] * b[0] + a[1] * b[2],
  a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2],
  a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4],
  a[4] * b[1] + a[5] * b[3] + b[5],
];
const IDENT = [1, 0, 0, 1, 0, 0];
const isWhite = (c) => c[0] >= 250 && c[1] >= 250 && c[2] >= 250;
// pdf.js wraps some matrices one level deeper depending on the version/op, so accept both shapes.
const mat = (a) => Array.from(Array.isArray(a[0]) || ArrayBuffer.isView(a[0]) ? a[0] : a);

function parseColor(args) {
  if (typeof args[0] === 'string') {
    const h = args[0].replace('#', '');
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  if (args.length === 1) return [args[0], args[0], args[0]]; // gray
  return [args[0], args[1], args[2]];
}

/**
 * @returns {Promise<Array<{text:string,x:number,y:number,x2:number,fs:number,color:number[],
 *           chars:string[],adv:number[]}>>}
 */
export async function readTextRuns(page, lib, opts = {}) {
  const { OPS } = lib;
  const vp = page.getViewport({ scale: 1 });
  const ol = await page.getOperatorList();
  const { fnArray, argsArray } = ol;

  // Optional /ActualText spans (see actualText.js): one entry per text-showing operator. Only trusted when the number of
  // operators matches what pdf.js saw, so a mismatch can never shift the text of one operator onto another.
  const SHOW_OPS = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
  const showCount = fnArray.reduce((n, f) => n + (SHOW_OPS.has(f) ? 1 : 0), 0);
  const actual = opts.actual && opts.actual.length === showCount ? opts.actual : null;
  let showIndex = 0, actualUsed = 0;
  const spanRun = new Map();

  let ctm = IDENT.slice();
  let fill = [0, 0, 0];
  const stack = [];
  let tm = IDENT, tlm = IDENT;
  let fontSize = 1, leading = 0, charSp = 0, wordSp = 0, hScale = 1, fontMat = 0.001, curFont = null;
  const rules = [];                                  // thin filled/stroked bars: candidate underlines (page coordinates)
  let pendingRects = [];                             // old pdf.js path format: rectangles waiting for their paint operator
  // Glyph widths are expressed in glyph space; Type 3 fonts have their own (often 1/2048) font matrix.
  const fontMatrixOf = (name) => {
    try {
      const f = page.commonObjs.has(name) ? page.commonObjs.get(name) : null;
      const m = f?.fontMatrix?.[0];
      return m && Number.isFinite(m) && m > 0 ? m : 0.001;
    } catch { return 0.001; }
  };
  const runs = [];

  // Weight/italic of a font. Several independent signals, because pdf.js only reports some of them:
  //  - the font's name ("TimesNewRomanPS-BoldMT"): present on the font object only when the document was opened with
  //    { fontExtraProperties: true } (both extractors do that); without it the name is empty and nothing looked bold
  //  - the booleans pdf.js derives itself (bold / black / italic), which are always exported
  //  - the weight / style pdf.js passes on for system fonts, and the PDF's own FontDescriptor (opts.fontInfo)
  const styleCache = new Map();
  const fontsSeen = new Map();
  const fontStyle = (id) => {
    if (styleCache.has(id)) return styleCache.get(id);
    let f = null;
    try { f = page.commonObjs.has(id) ? page.commonObjs.get(id) : null; } catch { /* font not loaded */ }
    const name = String(f?.name ?? f?.psName ?? '');
    const d = opts.fontInfo?.get(name) ?? opts.fontInfo?.get(name.replace(/^[A-Z]{6}\+/, ''));
    const sys = f?.systemFontInfo, css = f?.cssFontInfo;
    const weight = Number(d?.weight ?? 0) || Number(sys?.weight ?? 0) || Number(css?.fontWeight ?? 0);
    const style = {
      bold: weight >= 600 || /bold|black|heavy|semibold|demibold/i.test(name) || f?.bold === true || f?.black === true,
      italic: Boolean(d?.italic) || /italic|oblique/i.test(name) || f?.italic === true || /italic|oblique/i.test(String(sys?.style ?? css?.fontStyle ?? '')),
    };
    fontsSeen.set(id, { name: name || null, ...style });
    styleCache.set(id, style);
    return style;
  };

  const toPage = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const addRule = (minX, minY, maxX, maxY, stroke) => {
    const m = mul(ctm, vp.transform);
    const pts = [toPage(m, minX, minY), toPage(m, maxX, minY), toPage(m, minX, maxY), toPage(m, maxX, maxY)];
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const h = y1 - y0, w = x1 - x0;
    if (w < 3 || w > vp.width * 0.9 || h > (stroke ? 0.6 : 2.5)) return;       // not a thin bar
    if (!stroke && isWhite(fill)) return;                                        // invisible
    rules.push({ x0, x1, y: (y0 + y1) / 2 });
  };

  const moveText = (tx, ty) => { tlm = mul([1, 0, 0, 1, tx, ty], tlm); tm = tlm; };

  const showText = (items) => {
    const start = mul(mul(tm, ctm), vp.transform);
    const chars = [], adv = [];
    let dx = 0; // advance in text space (pre-Tm), already scaled by font size
    const unit = Math.hypot(start[2], start[3]); // pt per text-space unit (vertical axis)
    const push = (ch, w) => { chars.push(ch); adv.push(w * Math.abs(unit)); };
    for (const g of items) {
      if (typeof g === 'number') {                       // TJ kerning adjustment
        const move = (-g / 1000) * fontSize * hScale;
        if (move > fontSize * 0.15) push(' ', move);       // wide gap == implicit space
        else if (adv.length) adv[adv.length - 1] += move * Math.abs(unit);
        dx += move;
        continue;
      }
      if (!g || g.width === undefined) continue;   // (blank glyph slots)
      let w = g.width * fontMat * fontSize + charSp + (g.unicode === ' ' ? wordSp : 0);
      w *= hScale;
      // an unmapped zero-width glyph is a combining mark (Indic reph); keep a marker so it can be put back in order
      push(g.unicode === '\u0000' && !g.width ? '\u0001' : (g.unicode ?? ''), w);
      dx += w;
    }
    const end = mul(mul(mul([1, 0, 0, 1, dx, 0], tm), ctm), vp.transform);
    // text drawn at an angle (diagonal watermarks such as the candidate id) is never content
    const rotated = Math.abs(start[1]) > 0.05 * Math.abs(start[0] || 1e-9) || Math.abs(start[2]) > 0.05 * Math.abs(start[3] || 1e-9);
    const run = {
      text: chars.join(''),
      rotated,
      x: start[4], y: start[5], x2: end[4],
      fs: Math.abs(fontSize) * unit,
      color: fill.slice(),
      font: curFont,
      chars, adv,
    };
    const act = actual ? actual[showIndex] : null;
    showIndex++;
    const evenly = (r) => { r.adv = r.chars.map(() => Math.abs(r.x2 - r.x) / Math.max(1, r.chars.length)); };
    if (act) {
      actualUsed++;
      const owner = spanRun.get(act.span);
      if (owner) {                           // another glyph group of the same cluster: widen the run that carries the text
        owner.x = Math.min(owner.x, run.x); owner.x2 = Math.max(owner.x2, run.x2); evenly(owner);
      } else {                               // first glyphs of the cluster: the logical text from the file replaces the glyph text
        run.text = act.text.replace(/\u00A0/g, ' ');
        run.chars = run.text.split('');
        evenly(run);
        run.fromActualText = true;
        spanRun.set(act.span, run);
        runs.push(run);
      }
    } else runs.push(run);
    tm = mul([1, 0, 0, 1, dx, 0], tm);
  };

  for (let i = 0; i < fnArray.length; i++) {
    const a = argsArray[i];
    switch (fnArray[i]) {
      // the graphics state includes the text state (font, size, spacing): q/Q must save and restore all of it
      case OPS.save: stack.push({ ctm, fill, fontSize, fontMat, charSp, wordSp, hScale, leading, curFont }); break;
      case OPS.restore: if (stack.length) ({ ctm, fill, fontSize, fontMat, charSp, wordSp, hScale, leading, curFont } = stack.pop()); break;
      case OPS.transform: ctm = mul(mat(a), ctm); break;
      case OPS.constructPath: {
        // pdf.js >= 5: [paintOp, [pathData], [minX, minY, maxX, maxY]]; older: [[ops], [coords]] followed by a paint operator
        if (typeof a[0] === 'number') {
          const mm = a[2];
          const paint = a[0];
          if (mm && mm.length === 4 && (paint === OPS.fill || paint === OPS.eoFill || paint === OPS.fillStroke || paint === OPS.eoFillStroke)) addRule(mm[0], mm[1], mm[2], mm[3], false);
          else if (mm && mm.length === 4 && (paint === OPS.stroke || paint === OPS.closeStroke)) addRule(mm[0], mm[1], mm[2], mm[3], true);
        } else if (Array.isArray(a[0]) || ArrayBuffer.isView(a[0])) {
          let k = 0;
          for (const op of a[0]) {
            if (op === OPS.rectangle) { const [x, y, w, h] = [a[1][k], a[1][k + 1], a[1][k + 2], a[1][k + 3]]; pendingRects.push([x, y, x + w, y + h]); k += 4; }
            else if (op === OPS.moveTo || op === OPS.lineTo) k += 2;
            else if (op === OPS.curveTo) k += 6;
            else if (op === OPS.curveTo2 || op === OPS.curveTo3) k += 4;
          }
        }
        break;
      }
      case OPS.fill: case OPS.eoFill: case OPS.fillStroke: case OPS.eoFillStroke:
        for (const r of pendingRects) addRule(Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3]), false);
        pendingRects = []; break;
      case OPS.stroke: case OPS.closeStroke:
        for (const r of pendingRects) addRule(Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3]), true);
        pendingRects = []; break;
      case OPS.endPath: pendingRects = []; break;
      case OPS.setFillRGBColor:
      case OPS.setFillGray: fill = parseColor(a); break;
      case OPS.beginText: tm = IDENT; tlm = IDENT; break;
      case OPS.setFont: fontSize = a[1]; fontMat = fontMatrixOf(a[0]); curFont = a[0]; break;
      case OPS.setCharSpacing: charSp = a[0]; break;
      case OPS.setWordSpacing: wordSp = a[0]; break;
      case OPS.setHScale: hScale = a[0] / 100; break;
      case OPS.setLeading: leading = a[0]; break;
      case OPS.setTextMatrix: tm = mat(a); tlm = tm; break;
      case OPS.moveText: moveText(a[0], a[1]); break;
      case OPS.setLeadingMoveText: leading = -a[1]; moveText(a[0], a[1]); break;
      case OPS.nextLine: moveText(0, -leading); break;
      case OPS.showText:
      case OPS.showSpacedText: showText(a[0]); break;
      case OPS.nextLineShowText: moveText(0, -leading); showText(a[0]); break;
      case OPS.nextLineSetSpacingShowText:
        wordSp = a[0]; charSp = a[1]; moveText(0, -leading); showText(a[2]); break;
      default: break;
    }
  }
  const kept = runs.filter((r) => r.text.length);
  markScripts(kept);
  applyFormatting(kept, fontStyle, rules);
  const out = splitLabelRuns(kept);
  out.fontsSeen = [...fontsSeen.values()];       // diagnostics: what was concluded for every font of the page
  out.actualTextUsed = actualUsed;            // how many operators were replaced by /ActualText (0 = plain glyph text)
  return out;
}

/**
 * Sometimes the "Q.10" label and the first words of the question are one single text run ("Q.10  A, B, C …").
 * Cut such a run in two so the label can be found on its own.
 */
function splitLabelRuns(runs) {
  const out = [];
  for (const r of runs) {
    const m = r.text.match(/^(Q\.?\s?\d+)(\s+)(\S[\s\S]*)$/i) || r.text.match(/^(Q\.\d+)()([^\d\s.][\s\S]*)$/i);
    if (!m || r.chars.length !== r.text.length) { out.push(r); continue; }
    const n1 = m[1].length, n2 = n1 + m[2].length;
    const w1 = r.adv.slice(0, n1).reduce((a, b) => a + b, 0), w2 = r.adv.slice(0, n2).reduce((a, b) => a + b, 0);
    const dir = r.x2 >= r.x ? 1 : -1;
    out.push({ ...r, text: m[1], chars: r.chars.slice(0, n1), adv: r.adv.slice(0, n1), ul: r.ul ? r.ul.slice(0, n1) : null, x2: r.x + dir * w1 });
    out.push({ ...r, text: r.text.slice(n2), chars: r.chars.slice(n2), adv: r.adv.slice(n2), ul: r.ul ? r.ul.slice(n2) : null, x: r.x + dir * w2 });
  }
  return out;
}


/**
 * Superscripts / subscripts: a clearly smaller run whose baseline is raised (or lowered) against a larger neighbour on
 * its left. Marked on the run (`script`) and snapped onto the neighbour's baseline, so that every later stage groups it into
 * the same visual line as ordinary text instead of treating it as a separate line or dropping it.
 */
function markScripts(runs) {
  const hosts = runs.filter((r) => !r.rotated && r.text.trim());
  for (const r of runs) {
    if (r.rotated || !r.text.trim() || r.script) continue;
    let best = null, bestGap = Infinity;
    for (const h of hosts) {
      if (h === r || h.fs < r.fs * 1.15) continue;
      const d = h.y - r.y;                                           // > 0: r sits above the host's baseline
      const raised = d > 0.15 * h.fs && d < 0.85 * h.fs;
      const lowered = d < -0.08 * h.fs && d > -0.55 * h.fs;
      if (!raised && !lowered) continue;
      const left = Math.min(h.x, h.x2) - 0.3 * h.fs, right = Math.max(h.x, h.x2) + 0.8 * h.fs;
      if (r.x < left || r.x > right) continue;
      const gap = Math.abs(r.x - Math.max(h.x, h.x2));
      if (gap < bestGap) { best = { h, raised }; bestGap = gap; }
    }
    if (best) { r.script = best.raised ? 'sup' : 'sub'; r.y = best.h.y; }
  }
}

/** Per-run weight/italic and per-character underline (a thin bar just under the baseline of the characters). */
function applyFormatting(runs, fontStyle, rules) {
  for (const r of runs) {
    const st = r.font ? fontStyle(r.font) : { bold: false, italic: false };
    r.bold = st.bold; r.italic = st.italic; r.ul = null;
    if (!rules.length || r.rotated) continue;
    const lo = Math.min(r.x, r.x2), hi = Math.max(r.x, r.x2);
    const near = rules.filter((u) => u.y > r.y - 0.12 * r.fs && u.y < r.y + 0.34 * r.fs && u.x1 > lo + 0.5 && u.x0 < hi - 0.5);
    if (!near.length) continue;
    const dir = r.x2 >= r.x ? 1 : -1;
    let x = r.x;
    const ul = r.chars.map((ch, i) => {
      const w = r.adv[i] ?? 0, cx = x + (dir * w) / 2;
      x += dir * w;
      return near.some((u) => cx >= u.x0 - 0.6 && cx <= u.x1 + 0.6);
    });
    if (ul.some((v, i) => v && /\S/.test(r.chars[i]))) r.ul = ul;
  }
}
