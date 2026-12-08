import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { sanitizeQuestionHtml } from "../lib/richText.js";

/**
 * A small contenteditable editor producing the same sanitised html the question renderer
 * understands (bold, italic, underline, sup/sub, lists, line breaks).
 *
 * Images are not edited here. Inline image positions are represented by non-editable "chips"
 * and serialise to [[<KIND>_IMAGE_n]] tokens; the parent manages the image list and calls
 * insertImage(n) / removeImage(n) through the ref.
 *
 * Uncontrolled on purpose (value is only read on mount) so the caret never jumps; give it a
 * new `key` to load different content.
 */

const chipHtml = (n) => `<span class="rt-chip" data-img="${n}" contenteditable="false">Image ${n + 1}</span>`;

// A zero-width space after each chip gives the caret somewhere to go: browsers cannot place it
// after a trailing non-editable element, which made it impossible to type after an inline image.
const CARET_ANCHOR = "\u200b";

function toEditorHtml(html, kind) {
  const tokens = new RegExp(`\\[\\[${kind}_IMAGE_(\\d+)\\]\\]`, "g");
  return (html || "").replace(tokens, (_, n) => `${chipHtml(Number(n))}${CARET_ANCHOR}`);
}

function serialise(root, kind) {
  const clone = root.cloneNode(true);
  clone.querySelectorAll(".rt-chip").forEach((chip) => {
    chip.replaceWith(document.createTextNode(`[[${kind}_IMAGE_${chip.getAttribute("data-img")}]]`));
  });
  const html = sanitizeQuestionHtml(clone.innerHTML.replace(/\u200b/g, ""))
    .replace(/(?:<br\s*\/?>|\s|&nbsp;)+$/i, "")
    .replace(/^(?:<br\s*\/?>|\s)+/i, "");
  return html.replace(/<(div|p)>\s*<\/\1>/gi, "").trim();
}

const COMMANDS = [
  { cmd: "bold", label: <strong>B</strong>, title: "Bold (Ctrl+B)" },
  { cmd: "italic", label: <em>I</em>, title: "Italic (Ctrl+I)" },
  { cmd: "underline", label: <u>U</u>, title: "Underline (Ctrl+U)", full: true },
  { cmd: "superscript", label: <span>x<sup>2</sup></span>, title: "Superscript" },
  { cmd: "subscript", label: <span>x<sub>2</sub></span>, title: "Subscript" },
  { cmd: "insertUnorderedList", label: "• List", title: "Bulleted list", full: true },
  { cmd: "insertOrderedList", label: "1. List", title: "Numbered list", full: true },
  { cmd: "removeFormat", label: "Clear", title: "Clear formatting", full: true },
];

const RichTextField = forwardRef(function RichTextField(
  { initialHtml = "", onChange, kind = "QUESTION", placeholder = "", compact = false, label, invalid = false, id },
  ref,
) {
  const editorRef = useRef(null);
  const changeRef = useRef(onChange);
  useEffect(() => {
    changeRef.current = onChange;
  });
  const lastRef = useRef("");

  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    el.innerHTML = toEditorHtml(initialHtml, kind);
    lastRef.current = serialise(el, kind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Only reports real changes, so merely focusing/blurring never marks a form as edited.
  const emit = () => {
    const el = editorRef.current;
    if (!el) return;
    const next = serialise(el, kind);
    if (next === lastRef.current) return;
    lastRef.current = next;
    changeRef.current?.(next);
  };

  useImperativeHandle(ref, () => ({
    focus: () => editorRef.current?.focus(),
    insertImage(n) {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      const selection = window.getSelection();
      if (!selection.rangeCount || !el.contains(selection.anchorNode)) {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      document.execCommand("insertHTML", false, `${chipHtml(n)}&nbsp;`);
      emit();
    },
    removeImage(n) {
      const el = editorRef.current;
      if (!el) return;
      el.querySelectorAll(".rt-chip").forEach((chip) => {
        const at = Number(chip.getAttribute("data-img"));
        if (at === n) chip.remove();
        else if (at > n) {
          chip.setAttribute("data-img", String(at - 1));
          chip.textContent = `Image ${at}`;
        }
      });
      emit();
    },
    hasImage: (n) => Boolean(editorRef.current?.querySelector(`.rt-chip[data-img="${n}"]`)),
  }));

  const run = (cmd) => {
    editorRef.current?.focus();
    document.execCommand(cmd, false, null);
    emit();
  };

  return (
    <div className={`rt ${compact ? "rt-compact" : ""} ${invalid ? "is-invalid" : ""}`}>
      <div className="rt-toolbar" role="toolbar" aria-label="Formatting">
        {COMMANDS.filter((c) => !compact || !c.full).map((c) => (
          <button
            key={c.cmd}
            type="button"
            className="rt-btn"
            title={c.title}
            aria-label={c.title}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => run(c.cmd)}
          >
            {c.label}
          </button>
        ))}
      </div>
      <div
        id={id}
        ref={editorRef}
        className="rt-editor rich"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        aria-invalid={invalid || undefined}
        data-placeholder={placeholder}
        spellCheck
        onInput={emit}
        onBlur={emit}
        onPaste={(event) => {
          event.preventDefault();
          const text = event.clipboardData.getData("text/plain");
          document.execCommand("insertText", false, text);
        }}
      />
    </div>
  );
});

export default RichTextField;
