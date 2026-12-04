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
  let fontSize = 1, leading = 0, charSp = 0, wordSp = 0, hScale = 1, fontMat = 0.001;
  // Glyph widths are expressed in glyph space; Type 3 fonts have their own (often 1/2048) font matrix.
  const fontMatrixOf = (name) => {
    try {
      const f = page.commonObjs.has(name) ? page.commonObjs.get(name) : null;
      const m = f?.fontMatrix?.[0];
      return m && Number.isFinite(m) && m > 0 ? m : 0.001;
    } catch { return 0.001; }
  };
  const runs = [];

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
      case OPS.save: stack.push({ ctm, fill, fontSize, fontMat, charSp, wordSp, hScale, leading }); break;
      case OPS.restore: if (stack.length) ({ ctm, fill, fontSize, fontMat, charSp, wordSp, hScale, leading } = stack.pop()); break;
      case OPS.transform: ctm = mul(mat(a), ctm); break;
      case OPS.setFillRGBColor:
      case OPS.setFillGray: fill = parseColor(a); break;
      case OPS.beginText: tm = IDENT; tlm = IDENT; break;
      case OPS.setFont: fontSize = a[1]; fontMat = fontMatrixOf(a[0]); break;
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
  const out = splitLabelRuns(runs.filter((r) => r.text.length));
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
    out.push({ ...r, text: m[1], chars: r.chars.slice(0, n1), adv: r.adv.slice(0, n1), x2: r.x + dir * w1 });
    out.push({ ...r, text: r.text.slice(n2), chars: r.chars.slice(n2), adv: r.adv.slice(n2), x: r.x + dir * w2 });
  }
  return out;
}
