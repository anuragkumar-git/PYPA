import React, { useMemo } from "react";
import StoredImage from "./StoredImage.jsx";
import { LABELS } from "../lib/constants.js";
import { normalizeForCompare, sanitizeQuestionHtml } from "../lib/richText.js";
import { isImagePath } from "../lib/schema.js";
import { NotesPreview } from "../ui/Primitives.jsx";

/**
 * The one place questions are rendered — the exam, exam review and the question bank all
 * use these components. Handles every shape the app has ever stored:
 *  - rich html with [[QUESTION_IMAGE_n]] / [[PASSAGE_IMAGE_n]] / [[OPTION_IMAGE_n]] tokens
 *  - plain text + attached images
 *  - PDF "snapshot" questions, shared passages, image-only options
 */

const TOKEN_SPLIT = /(\[\[(?:QUESTION|PASSAGE|OPTION)_IMAGE_\d+\]\])/g;
const TOKEN_ONE = /^\[\[(QUESTION|PASSAGE|OPTION)_IMAGE_(\d+)\]\]$/;

/** Convert sanitised html to React, swapping image tokens for stored images. */
function buildNodes(html, paperId, resolveToken, imageClass) {
  const used = new Set();
  const doc = new DOMParser().parseFromString(
    sanitizeQuestionHtml(html),
    "text/html",
  );

  const renderText = (text, key) =>
    text.split(TOKEN_SPLIT).map((part, i) => {
      const match = part.match(TOKEN_ONE);
      if (!match)
        return part ? (
          <React.Fragment key={`${key}-t${i}`}>{part}</React.Fragment>
        ) : null;
      const path = resolveToken(match[1], Number(match[2]));
      if (!path) return null; // unresolved legacy token: never show the raw placeholder
      used.add(path);
      return (
        <StoredImage
          key={`${key}-i${i}`}
          paperId={paperId}
          path={path}
          className={imageClass}
          alt=""
        />
      );
    });

  const renderNode = (node, key) => {
    if (node.nodeType === 3) return renderText(node.nodeValue || "", key);
    if (node.nodeType !== 1) return null;
    const tag = node.tagName.toLowerCase();
    const props = { key };
    if (tag === "td" || tag === "th") {
      if (node.hasAttribute("colspan"))
        props.colSpan = Number(node.getAttribute("colspan"));
      if (node.hasAttribute("rowspan"))
        props.rowSpan = Number(node.getAttribute("rowspan"));
      if (node.hasAttribute("align")) props.align = node.getAttribute("align");
    }
    const children = Array.from(node.childNodes).map((child, i) =>
      renderNode(child, `${key}.${i}`),
    );
    return React.createElement(tag, props, ...children);
  };

  const nodes = Array.from(doc.body.childNodes).map((node, i) =>
    renderNode(node, `n${i}`),
  );
  return { nodes, used };
}

/** Rich html (or plain text) followed by any attached images the html did not place inline. */
function RichBlock({
  html,
  text,
  paperId,
  images = [],
  tokenKinds,
  imageClass = "q-img",
  className = "",
  singleImage = false,
}) {
  const rendered = useMemo(() => {
    if (!html) return null;
    return buildNodes(
      html,
      paperId,
      (kind, n) => {
        if (!tokenKinds.includes(kind)) return null;
        // An option carries at most one image, whatever index its token has.
        if (singleImage) return images[0] ?? null;
        return images[n] ?? null;
      },
      imageClass,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    html,
    paperId,
    imageClass,
    singleImage,
    images.join("|"),
    tokenKinds.join("|"),
  ]);

  const leftovers = images.filter((path) => !rendered?.used.has(path));
  return (
    <div className={`rich ${className}`}>
      {rendered ? (
        rendered.nodes
      ) : text ? (
        <p className="rich-plain">{text}</p>
      ) : null}
      {leftovers.map((path) => (
        <div className="q-img-block" key={path}>
          <StoredImage
            paperId={paperId}
            path={path}
            className={imageClass}
            alt="Question illustration"
          />
        </div>
      ))}
    </div>
  );
}

const plain = (html) =>
  normalizeForCompare(String(html || "").replace(/<[^>]*>/g, " "));

/** Older Digialm imports stored the passage inside questionHtml as well as in `comprehension`. */
function stemAlreadyHasPassage(q) {
  const passage = normalizeForCompare(q.comprehension);
  if (passage.length < 20 || !q.questionHtml) return false;
  return plain(q.questionHtml).includes(passage.slice(0, 80));
}

export function PassageBlock({ question: q }) {
  const hasPassage = Boolean(
    q.comprehensionHtml || q.comprehension || q.comprehensionImages?.length,
  );
  if (!hasPassage || stemAlreadyHasPassage(q)) return null;
  return (
    // <aside className="q-passage" aria-label="Passage">
    <aside aria-label="Passage">
      {/* <span className="q-passage-label">Passage</span> */}
      <RichBlock
        html={q.comprehensionHtml}
        text={q.comprehension}
        paperId={q.paperId}
        images={q.comprehensionImages || []}
        tokenKinds={["PASSAGE"]}
      />
    </aside>
  );
}

export function QuestionStem({ question: q, showPassage = true }) {
  const snapshot = q.source?.hasQuestionSnapshot && q.questionImage;
  const images = q.questionImages?.length
    ? q.questionImages
    : q.questionImage
      ? [q.questionImage]
      : [];
  return (
    <div className="q-stem">
      {showPassage && <PassageBlock question={q} />}
      {snapshot ? (
        <div className="q-img-block">
          <StoredImage
            paperId={q.paperId}
            path={q.questionImage}
            className="q-img"
            alt="Question"
          />
        </div>
      ) : (
        <RichBlock
          html={q.questionHtml}
          text={q.question}
          paperId={q.paperId}
          images={images}
          tokenKinds={["QUESTION"]}
        />
      )}
    </div>
  );
}

export function OptionContent({ question: q, index }) {
  const html = q.optionHtml?.[index] || "";
  const text = q.options?.[index] || "";
  const extra = q.optionImageSources?.[index] || null;

  if (!html && isImagePath(text)) {
    return (
      <StoredImage
        paperId={q.paperId}
        path={text}
        className="opt-img"
        alt={`Option ${LABELS[index]}`}
      />
    );
  }
  return (
    <RichBlock
      html={html}
      text={text}
      paperId={q.paperId}
      images={extra ? [extra] : []}
      tokenKinds={["OPTION", "QUESTION"]}
      imageClass="opt-img"
      className="rich-option"
      singleImage
    />
  );
}

/**
 * Options list.
 *  - interactive: pass onSelect (exam). Static otherwise (question bank).
 *  - reveal: highlight the answer key, and the user's wrong pick if selectedIndex is set.
 */
export function OptionList({
  question: q,
  selectedIndex = null,
  reveal = false,
  onSelect,
  disabled = false,
  keyBadge = false,
  choiceLabel = "Choosen Option",
}) {
  const correct = q.correctAnswerIndex;
  return (
    <div
      className="opts"
      role={onSelect ? "radiogroup" : "list"}
      aria-label="Answer options"
    >
      {LABELS.map((label, i) => {
        const selected = selectedIndex === i;
        const isCorrect = reveal && correct === i;
        const isWrong = reveal && selected && correct !== i;
        const className = [
          "opt",
          selected ? "is-selected" : "",
          isCorrect ? "is-correct" : "",
          isWrong ? "is-wrong" : "",
          onSelect ? "is-interactive" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const body = (
          <>
            <span className="opt-label" aria-hidden="true">
              {/* {label} */}
            </span>
            <span className="opt-body">
              <OptionContent question={q} index={i} />
            </span>
            {keyBadge && isCorrect && (
              <span className="opt-tag ok">Answer</span>
            )}
            {reveal && selected && (
              <span className={`opt-tag ${isWrong ? "bad" : "ok"}`}>
                {choiceLabel}
              </span>
            )}
          </>
        );
        return onSelect ? (
          <button
            type="button"
            key={label}
            role="radio"
            aria-checked={selected}
            aria-label={`Option ${label}`}
            className={className}
            disabled={disabled}
            onClick={() => onSelect(i)}
          >
            {body}
          </button>
        ) : (
          <div key={label} className={className} role="listitem">
            {body}
          </div>
        );
      })}
    </div>
  );
}

export function Explanation({ question: q }) {
  if (!q.notes?.trim()) return null;
  return (
    <div className="q-explanation">
      <strong>Explanation / note</strong>
      {/* <p>{q.notes}</p> */}
      <NotesPreview value={q.notes} />
    </div>
  );
}

/** Stem + options (+ explanation) — what the question bank viewer shows. */
export default function QuestionView({
  question,
  reveal = true,
  selectedIndex = null,
  showExplanation = true,
  choiceLabel,
}) {
  return (
    <div className="q-view">
      <QuestionStem question={question} />
      <OptionList
        question={question}
        reveal={reveal}
        selectedIndex={selectedIndex}
        keyBadge
        choiceLabel={choiceLabel}
      />
      {showExplanation && <Explanation question={question} />}
    </div>
  );
}
