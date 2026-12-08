import { useEffect, useState } from "react";
import Modal from "../../ui/Modal.jsx";
import { Chip, Segmented } from "../../ui/Primitives.jsx";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Star,
  Trash2,
} from "../../ui/icons.js";
import QuestionView from "../../components/QuestionView.jsx";
import {
  LANGUAGES,
  hasTranslation,
  localizeQuestion,
} from "../../lib/language.js";
import { formatDuration, percent } from "../../lib/format.js";
import { isQuestionReady } from "../../lib/schema.js";
import { LABELS } from "../../lib/constants.js";

export function QuestionStatusChips({ question, stat }) {
  const ready = isQuestionReady(question);
  return (
    <>
      {!ready && <Chip tone="warn">Needs review</Chip>}
      {question.starred && <Chip tone="brand">Starred</Chip>}
      {hasTranslation(question) && (
        <Chip title="Available in English and Gujarati">EN + ગુ</Chip>
      )}
      {stat?.last === "correct" && <Chip tone="ok">Last: correct</Chip>}
      {stat?.last === "wrong" && <Chip tone="bad">Last: wrong</Chip>}
      {stat?.last === "skipped" && <Chip>Last: skipped</Chip>}
    </>
  );
}

/** Full question — rendered with the same components as the exam — with prev/next. */
export default function QuestionViewer({
  list,
  index,
  paperTitles,
  stats,
  onIndex,
  onClose,
  onEdit,
  onDelete,
  onStar,
}) {
  const question = list[index];
  const [lang, setLang] = useState("en"); // "en" | "gu" | "both"
  const anyTranslation = list.some((q) => hasTranslation(q));

  useEffect(() => {
    const onKey = (event) => {
      if (event.target.closest?.("input, textarea, select, [contenteditable]"))
        return;
      if (event.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      if (event.key === "ArrowRight" && index < list.length - 1)
        onIndex(index + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, list.length, onIndex]);

  if (!question) return null;
  const stat = stats.get(question.id);
  const flagged = !isQuestionReady(question);
  // the option the candidate originally marked in the imported response sheet, when the import has it
  const chosen = question.source?.originalChosenOptionIndex;
  const originalChoice =
    Number.isInteger(chosen) && chosen >= 0 && chosen < LABELS.length
      ? chosen
      : null;
  const originalVerdict =
    originalChoice === null || !Number.isInteger(question.correctAnswerIndex)
      ? null
      : originalChoice === question.correctAnswerIndex
        ? "Correct"
        : "Wrong";

  return (
    <Modal
      size="xl"
      title={`Question ${question.questionNumber}`}
      description={paperTitles.get(question.paperId) || question.paperId}
      onClose={onClose}
      footer={
        <div className="viewer-foot">
          <div className="viewer-actions">
            <button type="button" className={`btn icon-btn ${question.starred ? "btn-active is-on" : ""}`} onClick={() => onStar(question)} aria-pressed={question.starred}>
               <Star size={15} />{/* {question.starred ? "" : "Star"} */}
            </button>
            <button type="button" className="btn" onClick={() => onEdit(question)}><Pencil size={15} /> Edit</button>
            <button type="button" className="btn btn-danger-quiet" onClick={() => onDelete(question)}><Trash2 size={15} /> Delete</button>
          </div>
           <div className="viewer-nav">
            <button type="button" className="btn" disabled={index === 0} onClick={() => onIndex(index - 1)} aria-label="Previous question">
              <ChevronLeft size={16} /> Prev
            </button>
            <span className="muted small">{index + 1} / {list.length}</span>
            <button type="button" className="btn" disabled={index >= list.length - 1} onClick={() => onIndex(index + 1)} aria-label="Next question">
              Next <ChevronRight size={16} />
            </button>
          </div>
        </div>
      }
    >
      <div className="chip-row">
        {question.subject && <Chip>{question.subject}</Chip>}
        {question.topic && <Chip>{question.topic}</Chip>}
        <QuestionStatusChips question={question} stat={stat} />
        {originalChoice !== null && (
          <Chip
            tone={
              originalVerdict === "correct"
                ? "ok"
                : originalVerdict === "wrong"
                  ? "bad"
                  : undefined
            }
            title="Option marked in the imported response sheet"
          >
            {/* Original answer: {LABELS[originalChoice]} */}
            {originalVerdict ? `${originalVerdict}` : ""}
          </Chip>
        )}
      </div>

      {flagged && (
        <div className="callout callout-warn">
          <AlertTriangle size={16} />
          <div>
            <strong>Excluded from exams until reviewed.</strong>
            {question.reviewReasons?.length > 0 && (
              <ul>
                {question.reviewReasons.slice(0, 6).map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            )}
            <button
              type="button"
              className="link-btn"
              onClick={() => onEdit(question)}
            >
              Open editor to fix and mark ready
            </button>
          </div>
        </div>
      )}

      {anyTranslation && hasTranslation(question) && (
        <div className="lang-switch">
          <Segmented
            label="Question language"
            value={lang}
            onChange={setLang}
            options={[
              { value: "en", label: LANGUAGES.en.native },
              { value: "gu", label: LANGUAGES.gu.native },
              { value: "both", label: "Both" },
            ]}
          />
          {/* {!hasTranslation(question) && <span className="muted small">This question has a single language.</span>} */}
        </div>
      )}

      {lang === "both" && hasTranslation(question) ? (
        <div className="lang-both">
          <section aria-label={LANGUAGES.en.label}>
            <h4 className="lang-label">{LANGUAGES.en.native}</h4>
            <QuestionView
              question={question}
              reveal
              selectedIndex={originalChoice}
              choiceLabel="Chosen Option"
              showExplanation={false}
            />
          </section>
          <section aria-label={LANGUAGES.gu.label}>
            <h4 className="lang-label">{LANGUAGES.gu.native}</h4>
            <QuestionView
              question={localizeQuestion(question, "gu")}
              reveal
              selectedIndex={originalChoice}
              choiceLabel="Chosen Option"
            />
          </section>
        </div>
      ) : (
        <QuestionView
          question={localizeQuestion(question, lang === "both" ? "en" : lang)}
          reveal
          selectedIndex={originalChoice}
          choiceLabel="Chosen Option"
        />
      )}

      {stat && (
        <div className="q-history">
          <strong>Your exam history</strong>
          <span>
            {stat.attempts} attempt{stat.attempts === 1 ? "" : "s"} ·{" "}
            {percent(stat.correct, stat.attempts)}% correct · {stat.wrong} wrong
            · {stat.skipped} skipped · avg{" "}
            {formatDuration(stat.timeMs / stat.attempts)}
          </span>
        </div>
      )}
    </Modal>
  );
}
