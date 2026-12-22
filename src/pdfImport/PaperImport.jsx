import { sanitizeQuestionHtml } from "../lib/richText.js";
import { useEffect, useMemo, useRef, useState } from "react";
import "./pdfWorker.js";
import { extractPaper } from "./extractPaper.js";
import { extractAnswerKey } from "./extractAnswerKey.js";
import "./PaperImport.css";

function Pic({ img, alt }) {
  const url = useMemo(
    () => (img ? URL.createObjectURL(img.blob) : null),
    [img],
  );
  useEffect(() => () => url && URL.revokeObjectURL(url), [url]);
  if (!url) return null;
  return (
    <img
      className="pi-img"
      src={url}
      alt={alt}
      style={{ width: Math.round((img.width / img.scale) * 1.25) }}
    />
  );
}

/**
 * <PaperImport onImport={async (paper) => { …save to IndexedDB… }} onCancel={…} />
 * `paper` has the shape documented in README (images are Blobs).
 */
/** Extracted text with its bold / underline / superscript formatting (html is sanitised before it is shown). */
function Rich({ html, text }) {
  return html ? (
    <span dangerouslySetInnerHTML={{ __html: sanitizeQuestionHtml(html) }} />
  ) : (
    <>{text}</>
  );
}

const FIGURE_TOKEN = /\[\[QUESTION_IMAGE_(\d+)\]\]/;

/**
 * Question / Gujarati-question body for the review list: whole-question snapshot, or the text with its figures placed
 * where the extractor found them ([[QUESTION_IMAGE_n]] tokens in html), then any figure the html did not place.
 */
function QuestionBody({ snapshot, html, text, images = [], alt }) {
  if (snapshot) {
    return (
      <>
        <Pic img={snapshot} alt={alt} />
        {images.map((im, i) => <Pic key={i} img={im} alt={`${alt} figure`} />)}
      </>
    );
  }
  const placed = new Set();
  let body = null;
  if (html && FIGURE_TOKEN.test(html)) {
    const parts = html
      .replace(/<div>(\[\[QUESTION_IMAGE_\d+\]\])<\/div>/g, "$1")
      .split(/(\[\[QUESTION_IMAGE_\d+\]\])/);
    body = (
      <div className="pi-text">
        {parts.map((part, i) => {
          const m = part.match(/^\[\[QUESTION_IMAGE_(\d+)\]\]$/);
          if (!m) return part ? <span key={i} dangerouslySetInnerHTML={{ __html: sanitizeQuestionHtml(part) }} /> : null;
          const im = images[Number(m[1])];
          if (!im) return null;
          placed.add(Number(m[1]));
          return <Pic key={i} img={im} alt={`${alt} figure`} />;
        })}
      </div>
    );
  } else if (html || text) {
    body = (
      <p className="pi-text">
        <Rich html={html} text={text} />
      </p>
    );
  }
  return (
    <>
      {body}
      {images.map((im, i) => (placed.has(i) ? null : <Pic key={i} img={im} alt={`${alt} figure`} />))}
    </>
  );
}

export default function PaperImport({ onImport, onCancel, onPhaseChange, confirmDiscard }) {
  const [mode, setMode] = useState("response"); // response | answerkey
  const [phase, setPhase] = useState("idle"); // idle | working | review | saving | error
  const [progress, setProgress] = useState(null);
  const [paper, setPaper] = useState(null);
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const abort = useRef(null);
  const input = useRef(null);

  // Tell the host what we're doing so it can protect the work, and stop reading the PDF if we're closed.
  useEffect(() => {
    onPhaseChange?.(phase);
  }, [phase, onPhaseChange]);
  useEffect(
    () => () => {
      onPhaseChange?.("idle");
      abort.current?.abort();
    },
    [onPhaseChange],
  );

  async function start(file) {
    if (!file) return;
    if (!/pdf$/i.test(file.type) && !/\.pdf$/i.test(file.name)) {
      setError("Please choose a PDF file.");
      setPhase("error");
      return;
    }
    abort.current = new AbortController();
    setPhase("working");
    setError("");
    setProgress({ page: 0, pages: 0, questions: 0 });
    try {
      const run = mode === "answerkey" ? extractAnswerKey : extractPaper;
      const p = await run(file, {
        onProgress: setProgress,
        signal: abort.current.signal,
      });
      if (!p.questions.length)
        throw new Error(
          mode === "answerkey"
            ? "No questions were found. Is this an answer-key (Question Paper Preview) PDF?"
            : "No questions were found. Is this a response-sheet style PDF?",
        );
      setPaper(p);
      setPhase("review");
    } catch (e) {
      if (e.name === "AbortError") setPhase("idle");
      else {
        setError(e.message || String(e));
        setPhase("error");
      }
    }
  }

  const setCorrect = (qi, label) =>
    setPaper((p) => ({
      ...p,
      questions: p.questions.map((q, i) =>
        i !== qi
          ? q
          : {
              ...q,
              correct: label,
              options: q.options.map((o) => ({
                ...o,
                isCorrect: o.label === label,
              })),
              flags: q.flags.filter((f) => !f.endsWith("correct-marked")),
              answerEditedByUser: true,
            },
      ),
    }));

  async function save() {
    setPhase("saving");
    try {
      await onImport?.(paper);
    } catch (e) {
      setError(e.message || String(e));
      setPhase("error");
      return;
    }
    setPhase("idle");
    setPaper(null);
  }

  const stats = useMemo(
    () =>
      paper && {
        total: paper.questions.length,
        answered: paper.questions.filter((q) => q.correct).length,
        withImages: paper.questions.filter(
          (q) =>
            q.snapshot ||
            q.images.length ||
            q.options.some((o) => o.image || o.snapshot),
        ).length,
        gujarati: paper.questions.filter((q) => q.guj).length,
        flagged: paper.questions.filter((q) => q.flags.length).length,
        attempted: paper.questions.filter((q) => q.candidateChoice).length,
      },
    [paper],
  );

  if (phase === "idle" || phase === "error") {
    return (
      <div className="pi">
        <div className="pi-actions">
          {[
            ["response", "Response sheet"],
            ["answerkey", "Answer key"],
          ].map(([m, label]) => (
            <button
              key={m}
              type="button"
              className={`pi-btn${mode === m ? " primary" : ""}`}
              onClick={() => setMode(m)}
            >
              {label}
            </button>
          ))}
        </div>
        <div
          className={`pi-drop${over ? " over" : ""}`}
          onClick={() => input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            start(e.dataTransfer.files?.[0]);
          }}
        >
          {mode === "answerkey"
            ? "Drop an answer-key PDF here, or click to choose"
            : "Drop a previous-year paper PDF here, or click to choose"}
          <small>
            Processed entirely in your browser — nothing is uploaded.
          </small>
        </div>
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          hidden
          onChange={(e) => {
            start(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        {phase === "error" && <p className="pi-err">{error}</p>}
        {onCancel && (
          <div className="pi-actions">
            <button className="pi-btn" onClick={onCancel}>
              Cancel
            </button>
          </div>
        )}
      </div>
    );
  }

  if (phase === "working") {
    const pct = progress?.pages
      ? Math.round((progress.page / progress.pages) * 100)
      : 0;
    return (
      <div className="pi">
        <div>
          Reading page {progress?.page || "…"} of {progress?.pages || "…"} ·{" "}
          {progress?.questions ?? 0} questions found
        </div>
        <div className="pi-bar">
          <div style={{ width: `${pct}%` }} />
        </div>
        <button className="pi-btn" onClick={() => abort.current?.abort()}>
          Cancel
        </button>
      </div>
    );
  }

  const pool = onlyFlagged
    ? paper.questions.map((q, i) => [q, i]).filter(([q]) => q.flags.length)
    : paper.questions.map((q, i) => [q, i]);
  // const shown = showAll || onlyFlagged ? pool : pool.slice(0, 25);
  const shown = showAll || onlyFlagged ? pool : pool;
  const passageById = Object.fromEntries(
    (paper.passages ?? []).map((p) => [p.id, p]),
  );
  return (
    <div className="pi">
      <h2 htmlFor="pi-title-label" className="pi-title-label">
        Paper Title
      </h2>
      <input
        id="pi-title-label"
        className="pi-title"
        value={paper.title}
        onChange={(e) => setPaper({ ...paper, title: e.target.value })}
        aria-label="Paper title"
      />
      <div className="pi-chips">
        <span className="pi-chip">{stats.total} questions</span>
        <span
          className={`pi-chip${stats.answered < stats.total ? " warn" : ""}`}
        >
          {stats.answered} answers found
        </span>
        <span className="pi-chip">{stats.withImages} with images</span>
        {stats.gujarati > 0 && (
          <span className="pi-chip">{stats.gujarati} with Gujarati</span>
        )}
        {stats.attempted > 0 && (
          <span className="pi-chip">
            {stats.attempted} attempted on the sheet
          </span>
        )}
        {(paper.passages?.length ?? 0) > 0 && (
          <span className="pi-chip">{paper.passages.length} passages</span>
        )}
        {paper.sections.map((sec) => (
          <span key={sec.name + sec.startQuestion} className="pi-chip">
            {sec.name}: {sec.questionCount}
          </span>
        ))}
        {paper.meta.marking?.correct != null && (
          <span className="pi-chip">
            +{paper.meta.marking.correct} / −
            {paper.meta.marking.negativeRaw ?? 0}
          </span>
        )}
        {stats.flagged > 0 && (
          <span className="pi-chip warn">{stats.flagged} need a look</span>
        )}
      </div>
      {paper.warnings.map((w) => (
        <div key={w} className="pi-flag">
          {w}
        </div>
      ))}
      <div className="pi-actions">
        <button
          className="pi-btn primary"
          disabled={phase === "saving"}
          onClick={save}
        >
          <span>
            {phase === "saving" ? "Saving…" : `Import ${stats.total} questions`}
          </span>
        </button>
        <button
          className="pi-btn"
          disabled={phase === "saving"}
          onClick={async () => {
            if (confirmDiscard && !(await confirmDiscard())) return;
            setPaper(null);
            setPhase("idle");
          }}
        >
          Choose another PDF
        </button>
        {stats.flagged > 0 && (
          <label className="pi-chip">
            <input
              type="checkbox"
              checked={onlyFlagged}
              onChange={(e) => setOnlyFlagged(e.target.checked)}
            />{" "}
            only flagged
          </label>
        )}
      </div>
      <div className="pi-list">
        {shown.map(([q, qi], k) => {
          const prev = k > 0 ? shown[k - 1][0] : null;
          const pas =
            q.passageId && q.passageId !== prev?.passageId
              ? passageById[q.passageId]
              : null;
          return (
            <div key={q.id}>
              {pas && (
                <div className="pi-passage">
                  <strong>Passage</strong>
                  {pas.text && <p className="pi-text">{pas.text}</p>}
                  {pas.images.map((im, i) => (
                    <Pic key={i} img={im} alt="Passage figure" />
                  ))}
                </div>
              )}
              <div className={`pi-q${q.flags.length ? " flagged" : ""}`}>
                <div className="pi-qh">
                  <strong>Q.{q.number}</strong>
                  {q.section && <span>{q.section}</span>}
                  {q.candidateChoice && (
                    <span title="Option the candidate selected on the sheet">
                      · chosen {q.candidateChoice}
                      {q.status ? ` (${q.status})` : ""}
                    </span>
                  )}
                  {!q.candidateChoice && q.status && <span>· {q.status}</span>}
                </div>
                <QuestionBody snapshot={q.snapshot} html={q.html} text={q.text} images={q.images} alt={`Question ${q.number}`} />
                {q.options.map((o) => (
                  <button
                    key={o.label}
                    type="button"
                    className={`pi-opt${o.isCorrect ? " ok" : ""}${q.candidateChoice === o.label ? " chosen" : ""}`}
                    onClick={() => setCorrect(qi, o.label)}
                    title="Click to mark as the correct answer"
                  >
                    <b>{o.label}.</b>
                    {o.snapshot ? (
                      <Pic img={o.snapshot} alt={`Option ${o.label}`} />
                    ) : (
                      <>
                        <span>
                          <Rich html={o.html} text={o.text} />
                        </span>
                        <Pic img={o.image} alt={`Option ${o.label}`} />
                      </>
                    )}
                    <span style={{ marginLeft: "auto", whiteSpace: "nowrap" }}>
                      {q.candidateChoice === o.label && "● chosen "}
                      {o.isCorrect && "✓"}
                    </span>
                  </button>
                ))}
                {q.guj && (
                  <div className="pi-guj">
                    <small>ગુજરાતી</small>
                    <QuestionBody snapshot={q.guj.snapshot} html={q.guj.html} text={q.guj.text} images={q.guj.images} alt={`Question ${q.number} (Gujarati)`} />
                    {q.guj.options.map((o, i) => (
                      <div key={i} className="pi-guj-opt">
                        <b>{String.fromCharCode(65 + i)}.</b>{" "}
                        {o.snapshot ? (
                          <Pic
                            img={o.snapshot}
                            alt={`Option ${i + 1} (Gujarati)`}
                          />
                        ) : (
                          <span>
                            <Rich html={o.html} text={o.text} />
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {q.flags.length > 0 && (
                  <div className="pi-flag">⚠ {q.flags.join(", ")}</div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {!showAll && !onlyFlagged && pool.length > shown.length && (
        <div className="pi-actions">
          <button className="pi-btn" onClick={() => setShowAll(true)}>
            Show all {pool.length} questions
          </button>
        </div>
      )}
    </div>
  );
}
