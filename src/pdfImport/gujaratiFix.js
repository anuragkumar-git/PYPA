/**
 * gujaratiFix.js — repairs Gujarati text that pdf.js returns in *visual* (glyph) order.
 *
 * Browser-made / font-subsetted PDFs store the glyphs the way they are drawn, not the way Unicode wants them:
 *   • the vowel sign  ે ો ૈ …  is emitted AFTER the space that follows the word      "ત્યજ ેપંિડત"  → "ત્યજે પંડિત"
 *   • the short-i sign  િ  is drawn BEFORE its consonant                              "પંિડત"       → "પંડિત"
 *   • the reph  ર્  has no Unicode of its own and arrives as an invisible marker (\u0001, sometimes \u0000)   "અથ\u0000" → "અર્થ"
 *   • a conjunct is sometimes split by a space after the virama                       "યોગ્ ય"      → "યોગ્ય"
 * This only repairs the *order* of what is in the PDF. It cannot invent glyphs the PDF does not contain, so keep the
 * snapshot image as the source of truth and use the text for search / quick display.
 */
import { fixIndicVisualOrder } from './parsePaper.js';

const CONS = 'ક-હ';                      // ક … હ
const SIGN = 'ઁ-ઃા-ૌ';         // ઁ ં ઃ  ા િ ી ુ ૂ ૃ ૄ ૅ ે ૈ ૉ ો ૌ
const VIRAMA = '્';
// Which invisible character stands for the reph differs per PDF font. \u0001 is the common one; \u0000 is ALSO used by some
// fonts for other glyphs that have no Unicode (e.g. ક્ત / ખ્ય ligatures), so it is only treated as reph when asked for.
const markOf = (rephChars) => `[${rephChars.replace(/[\u0000-\u001f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))}]`;

/** True when the text shows the typical signs of visual-order output (so the fix is safe to apply). */
export function looksVisualOrder(text, rephChars = '\u0001') {
  const MARK = markOf(rephChars);
  if (!/[઀-૿]/.test(text)) return false;
  return (
    new RegExp(`[${CONS}${SIGN}]${MARK}`).test(text) ||          // invisible reph marker right after Gujarati
    new RegExp(`\\s[${SIGN}]`).test(text) ||                     // a vowel sign can never start a word
    new RegExp(`${VIRAMA}\\s+[${CONS}]`).test(text)              // conjunct torn apart by a space
  );
}

export function fixGujaratiVisualOrder(text, { rephChars = '\u0001' } = {}) {
  const MARK = markOf(rephChars);
  if (!/[઀-૿]/.test(text)) return fixIndicVisualOrder(text);   // Devanagari etc. keep the old behaviour
  const cluster = `([${CONS}](?:${VIRAMA}[${CONS}])*)`;
  let t = text
    // reph marker comes after the syllable it belongs to (cluster + vowel signs) but must be written before the cluster
    .replace(new RegExp(`${cluster}([${SIGN}]*)${MARK}`, 'g'), 'ર્$1$2')
    // "ગ્ ય" → "ગ્ય"
    .replace(new RegExp(`${VIRAMA}\\s+(?=[${CONS}])`, 'g'), VIRAMA)
    // "ત્યજ ે" → "ત્યજે " : the space and the vowel sign were emitted in the wrong order
    .replace(new RegExp(`([^\\s]) ([${SIGN}]+)[ ]?`, 'g'), '$1$2 ')
    .replace(/ +([?,.;:!)’'"])/g, '$1');
  t = fixIndicVisualOrder(t);        // existing rules: િ before its cluster, anusvara order, strips left-over markers
  return t.replace(/[ \t]{2,}/g, ' ').trim();
}
