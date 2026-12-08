// Single home for question-HTML sanitising. Previously lived in responseSheetParser.js
// and was imported from there by the exam and the editor.

const SAFE_TAGS = new Set([
  "br", "strong", "b", "em", "i", "u", "s", "del", "sup", "sub",
  "span", "p", "div", "table", "thead", "tbody", "tfoot", "tr", "td",
  "th", "ul", "ol", "li", "blockquote", "pre", "code",
]);
const DROP_TAGS = new Set([
  "script", "style", "iframe", "object", "embed", "form", "input", "button",
  "textarea", "select", "option", "svg", "math", "video", "audio", "link",
  "meta", "base", "canvas",
]);

export function sanitizeQuestionHtml(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  const parsed = new DOMParser().parseFromString(`<body>${value}</body>`, "text/html");
  const clean = (parent) => {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === Node.COMMENT_NODE) {
        node.remove();
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = node.tagName.toLowerCase();
      if (tag === "img" || DROP_TAGS.has(tag)) {
        node.remove();
        continue;
      }
      if (!SAFE_TAGS.has(tag)) {
        node.replaceWith(...Array.from(node.childNodes));
        continue;
      }
      for (const attribute of Array.from(node.attributes)) {
        const name = attribute.name.toLowerCase();
        const allowed =
          (tag === "td" || tag === "th") && ["colspan", "rowspan", "align"].includes(name);
        if (!allowed) node.removeAttribute(attribute.name);
      }
      clean(node);
    }
  };
  clean(parsed.body);
  return parsed.body.innerHTML;
}

export function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Plain text -> HTML preserving line breaks. */
export function textToHtml(text) {
  return escapeHtml(text).replace(/\r?\n/g, "<br>");
}

const IMAGE_TOKEN = /\[\[(?:QUESTION|PASSAGE|OPTION)_IMAGE_\d+\]\]/g;

/** HTML -> readable plain text (placeholders for images are dropped). */
export function htmlToText(html) {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  // Keep powers/indices readable once the formatting is gone: x<sup>2</sup> -> x^2, H<sub>2</sub> -> H_2
  doc.querySelectorAll("sup").forEach((el) => el.prepend("^"));
  doc.querySelectorAll("sub").forEach((el) => el.prepend("_"));
  doc.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
  doc.querySelectorAll("p, div, li, tr").forEach((el) => el.append("\n"));
  return (doc.body.textContent || "")
    .replace(IMAGE_TOKEN, "")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * True when the html carries anything plain text cannot represent (inline formatting, lists,
 * tables, image placeholders). Plain line breaks (br/div/p) do not count.
 */
export function hasRichFormatting(html) {
  return /<(?!\/?(?:br|div|p)\b)[a-z][^>]*>|\[\[(?:QUESTION|PASSAGE|OPTION)_IMAGE_\d+\]\]/i.test(html || "");
}

export function normalizeForCompare(value) {
  return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
}
