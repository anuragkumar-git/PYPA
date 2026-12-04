/**
 * actualText.js — reads /ActualText marked-content spans straight from a page's content stream.
 *
 * Why: PDFium (Chrome / Edge "Save as PDF") writes the glyphs of Indic scripts in drawing order and wraps every cluster in
 *        /Span <</ActualText <FEFF0AAE0ABE0A82>>> BDC … EMC
 * with the correct logical Unicode ("માં"). Glyphs such as the ligature બ્ર, સ્ર, શ્લ, દ્ર have <0000> in the font's ToUnicode
 * map, so pdf.js (which ignores ActualText and drops the property dictionary of BDC) returns nothing or garbage for them,
 * while the real text is sitting in the file. This module recovers it.
 *
 * Scope: classic xref tables and Flate / uncompressed content streams (what PDFium writes). For anything else it returns
 * null and the caller keeps the old behaviour — it never throws into the importer.
 *
 * createActualTextReader(bytes)(pageRef) → null | Array<{ text: string, span: number } | null>
 *   one entry per text-showing operator (Tj, TJ, ', ") of the page, in content-stream order, which is the same order in
 *   which pdf.js emits its showText / showSpacedText operators.
 */

const latin1 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return s; };
const toU8 = (s) => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; };
const WS = ' \t\r\n\f\0';
const DELIM = '()<>[]{}/%';

async function inflate(u8) {
  const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/* ---------------------------------------- file structure (classic xref only) ---------------------------------------- */
function readXref(text) {
  const xref = new Map();
  let pos = text.lastIndexOf('startxref');
  if (pos < 0) return null;
  let offset = parseInt(text.slice(pos + 9).trim(), 10);
  for (let guard = 0; Number.isFinite(offset) && guard < 50; guard++) {
    if (!/^\s*xref/.test(text.slice(offset, offset + 12))) return null;          // xref stream / object streams: not handled
    const end = text.indexOf('trailer', offset);
    if (end < 0) return null;
    const re = /(\d+)\s+(\d+)\s*\r?\n/g;                                            // subsection header "first count"
    const body = text.slice(offset + 4, end);
    let m, last = 0;
    const heads = [];
    while ((m = re.exec(body))) heads.push({ first: +m[1], count: +m[2], at: m.index + m[0].length });
    for (const h of heads) {
      for (let i = 0; i < h.count; i++) {
        const row = body.slice(h.at + i * 20, h.at + i * 20 + 20);
        const e = row.match(/^\s*(\d{10})\s+(\d{5})\s+([nf])/);
        if (!e) break;
        if (e[3] === 'n' && !xref.has(h.first + i)) xref.set(h.first + i, +e[1]);
        last = i;
      }
    }
    const trailer = text.slice(end, text.indexOf('startxref', end));
    const prev = trailer.match(/\/Prev\s+(\d+)/);
    if (/\/XRefStm/.test(trailer)) return null;
    if (!prev) break;
    offset = +prev[1];
  }
  return xref.size ? xref : null;
}

function matchDictEnd(text, start) {            // text[start..] begins with "<<"; return index after the matching ">>"
  let depth = 0;
  for (let i = start; i < text.length - 1; i++) {
    const two = text[i] + text[i + 1];
    if (two === '<<') { depth++; i++; } else if (two === '>>') { depth--; i++; if (!depth) return i + 1; }
    else if (text[i] === '(') { let d = 1; for (i++; i < text.length && d; i++) { if (text[i] === '\\') i++; else if (text[i] === '(') d++; else if (text[i] === ')') d--; } i--; }
  }
  return -1;
}

function readObject(text, bytes, xref, num) {
  const at = xref.get(num);
  if (at === undefined) return null;
  const head = text.slice(at, at + 40).match(/^\s*\d+\s+\d+\s+obj\s*/);
  if (!head) return null;
  const bodyAt = at + head[0].length;
  if (text.slice(bodyAt, bodyAt + 2) !== '<<') return { dict: text.slice(bodyAt, text.indexOf('endobj', bodyAt)), stream: null };
  const dictEnd = matchDictEnd(text, bodyAt);
  if (dictEnd < 0) return null;
  const dict = text.slice(bodyAt, dictEnd);
  const after = text.slice(dictEnd, dictEnd + 20).match(/^\s*stream\r?\n/);
  if (!after) return { dict, stream: null };
  const start = dictEnd + after[0].length;
  const len = dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
  let end = -1;
  if (len && /^\s*endstream/.test(text.slice(start + +len[1], start + +len[1] + 14))) end = start + +len[1];
  if (end < 0) end = text.indexOf('endstream', start);
  return end < 0 ? null : { dict, stream: bytes.subarray(start, end) };
}

async function pageContent(text, bytes, xref, pageNum) {
  const page = readObject(text, bytes, xref, pageNum);
  if (!page) return null;
  const arr = page.dict.match(/\/Contents\s*\[([^\]]*)\]/);
  const one = page.dict.match(/\/Contents\s+(\d+)\s+\d+\s+R/);
  const refs = arr ? [...arr[1].matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => +m[1]) : one ? [+one[1]] : [];
  if (!refs.length) return null;
  const parts = [];
  for (const n of refs) {
    const o = readObject(text, bytes, xref, n);
    if (!o?.stream) return null;
    const filter = o.dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/)?.[1] ?? '';
    if (!filter) parts.push(o.stream);
    else if (/^\s*\[?\s*\/FlateDecode\s*\]?\s*$/.test(filter) && !/\/DecodeParms/.test(o.dict)) parts.push(await inflate(o.stream));
    else return null;
    parts.push(toU8('\n'));
  }
  const total = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(total);
  let k = 0;
  for (const p of parts) { out.set(p, k); k += p.length; }
  return out;
}

/* -------------------------------------------- content-stream tokenizer -------------------------------------------- */
function decodeText(raw) {                     // PDF text string (already a byte string) → JS string
  if (raw.startsWith('\xFE\xFF')) { let s = ''; for (let i = 2; i + 1 < raw.length; i += 2) s += String.fromCharCode((raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1)); return s; }
  if (raw.startsWith('\xFF\xFE')) { let s = ''; for (let i = 2; i + 1 < raw.length; i += 2) s += String.fromCharCode((raw.charCodeAt(i + 1) << 8) | raw.charCodeAt(i)); return s; }
  return raw;
}

function* tokens(s) {
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (WS.includes(c)) { i++; continue; }
    if (c === '%') { while (i < n && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
    if (c === '/') { let j = i + 1; while (j < n && !WS.includes(s[j]) && !DELIM.includes(s[j])) j++; yield { t: 'name', v: s.slice(i + 1, j) }; i = j; continue; }
    if (c === '(') {
      let d = 1, j = i + 1, out = '';
      while (j < n && d) {
        const ch = s[j];
        if (ch === '\\') {
          const nx = s[j + 1];
          const oct = s.slice(j + 1, j + 4).match(/^[0-7]{1,3}/);
          if (oct) { out += String.fromCharCode(parseInt(oct[0], 8) & 255); j += 1 + oct[0].length; continue; }
          out += nx === 'n' ? '\n' : nx === 'r' ? '\r' : nx === 't' ? '\t' : nx === 'b' ? '\b' : nx === 'f' ? '\f' : nx === '\n' || nx === '\r' ? '' : nx;
          j += 2; continue;
        }
        if (ch === '(') d++; else if (ch === ')') { d--; if (!d) break; }
        out += ch; j++;
      }
      yield { t: 'str', v: out }; i = j + 1; continue;
    }
    if (c === '<' && s[i + 1] === '<') { yield { t: 'dict[' }; i += 2; continue; }
    if (c === '>' && s[i + 1] === '>') { yield { t: 'dict]' }; i += 2; continue; }
    if (c === '<') {
      const j = s.indexOf('>', i);
      const hex = s.slice(i + 1, j).replace(/\s+/g, '');
      let out = '';
      for (let k = 0; k < hex.length; k += 2) out += String.fromCharCode(parseInt(hex.slice(k, k + 2).padEnd(2, '0'), 16));
      yield { t: 'str', v: out }; i = j + 1; continue;
    }
    if (c === '[') { yield { t: 'arr[' }; i++; continue; }
    if (c === ']') { yield { t: 'arr]' }; i++; continue; }
    let j = i;
    while (j < n && !WS.includes(s[j]) && !DELIM.includes(s[j])) j++;
    if (j === i) { i++; continue; }
    const w = s.slice(i, j);
    yield /^[+-]?(\d+\.?\d*|\.\d+)$/.test(w) ? { t: 'num', v: parseFloat(w) } : { t: 'op', v: w };
    i = j;
  }
}

/** operand parser: arrays and dictionaries become JS values (strings stay as byte strings) */
function parseContent(s) {
  const shows = [];
  const frames = [];                            // marked-content stack: { actual: string|null, id }
  let spanId = 0;
  const stack = [[]];                           // operand stacks, one per open array / dict
  const kinds = ['top'];
  const push = (v) => stack[stack.length - 1].push(v);
  for (const tok of tokens(s)) {
    switch (tok.t) {
      case 'arr[': stack.push([]); kinds.push('arr'); break;
      case 'dict[': stack.push([]); kinds.push('dict'); break;
      case 'arr]': { if (kinds.at(-1) === 'arr') { kinds.pop(); const v = stack.pop(); push(v); } break; }
      case 'dict]': {
        if (kinds.at(-1) === 'dict') {
          kinds.pop();
          const items = stack.pop(), d = {};
          for (let k = 0; k + 1 < items.length; k += 2) if (items[k] && items[k].name !== undefined) d[items[k].name] = items[k + 1];
          push(d);
        }
        break;
      }
      case 'name': push({ name: tok.v }); break;
      case 'str': push({ str: tok.v }); break;
      case 'num': push(tok.v); break;
      case 'op': {
        if (kinds.length > 1) { push(tok.v); break; }          // 'R' of an indirect reference inside a dict etc.
        const ops = stack[0];
        if (tok.v === 'BDC') {
          const props = ops[1];
          const at = props && typeof props === 'object' && props.ActualText ? props.ActualText.str : undefined;
          frames.push({ actual: at === undefined ? null : decodeText(at), id: ++spanId });
        } else if (tok.v === 'BMC') frames.push({ actual: null, id: 0 });
        else if (tok.v === 'EMC') frames.pop();
        else if (tok.v === 'Tj' || tok.v === 'TJ' || tok.v === "'" || tok.v === '"') {
          let f = null;
          for (let k = frames.length - 1; k >= 0; k--) if (frames[k].actual !== null) { f = frames[k]; break; }
          shows.push(f ? { text: f.actual, span: f.id } : null);
        } else if (tok.v === 'BI') { /* inline image: skip to EI is handled by the tokenizer being lenient */ }
        stack[0] = [];
        break;
      }
      default: break;
    }
  }
  return shows;
}

/** Build once per document: `const read = createActualTextReader(bytes); const spans = await read(page.ref);` */
export function createActualTextReader(bytes) {
  let ctx;                                      // { text, xref } — the file as a string is built only once
  return async function readActualText(pageRef) {
    try {
      if (!pageRef || typeof DecompressionStream === 'undefined') return null;
      if (ctx === undefined) {
        const text = latin1(bytes);
        const xref = readXref(text);
        ctx = xref ? { text, xref } : null;
      }
      if (!ctx) return null;
      const content = await pageContent(ctx.text, bytes, ctx.xref, pageRef.num);
      if (!content) return null;
      const src = latin1(content);
      return src.includes('ActualText') ? parseContent(src) : null;
    } catch {
      return null;
    }
  };
}
