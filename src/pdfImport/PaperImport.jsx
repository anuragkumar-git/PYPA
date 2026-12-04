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

const IMPORT_MODES = [
  ["response", "Response sheet PDF"],
  ["answerkey", "Answer key PDF"],
  ["html", "Response sheet URL / HTML"],
  ["manual", "Manual paper"],
];

/**
 * Unified paper importer & creator dialog body.
 * Supports:
 * - Response sheet PDF (extractPaper)
 * - Answer key PDF (extractAnswerKey)
 * - TCS iON / Digialm response sheet URL or HTML file (via htmlImport prop)
 * - Manual paper creation (via manualPaper prop)
 */
export default function PaperImport({
  onImport,
  onCancel,
  initialMode = "response",
  htmlImport = null,
  manualPaper = null,
  dbBusy = false,
}) {
  const [mode, setMode] = useState(initialMode); // response | answerkey | html | manual
  const [phase, setPhase] = useState("idle"); // idle | working | review | saving | error
  const [progress, setProgress] = useState(null);
  const [paper, setPaper] = useState(null);
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const abort = useRef(null);
  const input = useRef(null);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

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
    onCancel?.();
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

  function renderModeTabs() {
    return (
      <div className="pi-actions" role="tablist" aria-label="Add paper method">
        {IMPORT_MODES.map(([m, label]) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            className={`pi-btn${mode === m ? " primary" : ""}`}
            disabled={dbBusy}
            onClick={() => {
              setMode(m);
              setError("");
              if (phase === "error") setPhase("idle");
            }}
          >
            {label}
          </button>
        ))}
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

  if (phase === "review" || phase === "saving") {
    const pool = onlyFlagged
      ? paper.questions.map((q, i) => [q, i]).filter(([q]) => q.flags.length)
      : paper.questions.map((q, i) => [q, i]);
    const shown = showAll || onlyFlagged ? pool : pool;
    const passageById = Object.fromEntries(
      (paper.passages ?? []).map((p) => [p.id, p]),
    );
    return (
      <div className="pi">
        <input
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
            onClick={() => {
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
                  {q.snapshot ? (
                    <Pic img={q.snapshot} alt={`Question ${q.number}`} />
                  ) : (
                    q.text && <p className="pi-text">{q.text}</p>
                  )}
                  {q.images.map((im, i) => (
                    <Pic key={i} img={im} alt={`Question ${q.number} figure`} />
                  ))}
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
                          <span>{o.text}</span>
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
                      {q.guj.snapshot ? (
                        <Pic
                          img={q.guj.snapshot}
                          alt={`Question ${q.number} (Gujarati)`}
                        />
                      ) : (
                        q.guj.text && <p className="pi-text">{q.guj.text}</p>
                      )}
                      {q.guj.images.map((im, i) => (
                        <Pic
                          key={i}
                          img={im}
                          alt={`Question ${q.number} figure (Gujarati)`}
                        />
                      ))}
                      {q.guj.options.map((o, i) => (
                        <div key={i} className="pi-guj-opt">
                          <b>{String.fromCharCode(65 + i)}.</b>{" "}
                          {o.snapshot ? (
                            <Pic
                              img={o.snapshot}
                              alt={`Option ${i + 1} (Gujarati)`}
                            />
                          ) : (
                            <span>{o.text}</span>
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

  if (mode === "html" && htmlImport) {
    return (
      <div className="pi">
        {renderModeTabs()}
        <div className="manual-builder add-paper-tab-panel">
          <div className="manual-builder-heading">
            <div>
              <h3>Import TCS iON / Digialm response sheet</h3>
              <p>
                Import a saved HTML response sheet or fetch its page URL. Both
                inputs use the same TCS iON / Digialm parser.
              </p>
            </div>
          </div>

          <div className="manual-form-grid">
            <label>
              Paper ID <span className="required-mark">*</span>
              <input
                type="text"
                value={htmlImport.paperId}
                onChange={(e) =>
                  htmlImport.onPaperIdChange(
                    e.target.value.replace(/\s+/g, "-"),
                  )
                }
                placeholder="RRB-JE-2026-10-27-S1"
                maxLength={80}
              />
              <small>Unique ID used to identify this paper in PYPA.</small>
            </label>

            <label className="response-url-field">
              Response-sheet URL
              <input
                type="url"
                value={htmlImport.url}
                onChange={(e) => htmlImport.onUrlChange(e.target.value)}
                placeholder="https://rrb.digialm.com/..."
                disabled={dbBusy}
              />
              <small>
                Paste the full response-sheet page URL. URL fetching requires
                the configured Worker endpoint.
              </small>
              <button
                type="button"
                className="button outline"
                onClick={htmlImport.onFetchUrl}
                disabled={dbBusy || !htmlImport.url.trim()}
              >
                {dbBusy ? "Fetching…" : "Fetch from URL"}
              </button>
            </label>

            <label>
              HTML response sheet <span className="required-mark">*</span>
              <input
                type="file"
                accept=".html,.htm,text/html"
                onChange={htmlImport.onFileChange}
                disabled={dbBusy}
              />
              <small>
                Upload a saved .html or .htm file, or use the URL field above.
              </small>
            </label>
          </div>

          {htmlImport.error && (
            <p className="pi-err" role="alert">
              {htmlImport.error}
            </p>
          )}

          {htmlImport.preview && (
            <div className="stats" style={{ marginTop: 12 }}>
              <div>
                <small>Questions found</small>
                <b>{htmlImport.preview.metadata.totalQuestions}</b>
              </div>
              <div>
                <small>Embedded images</small>
                <b>{htmlImport.preview.imageEntries.length}</b>
              </div>
              <div>
                <small>Needs review</small>
                <b>{htmlImport.preview.questionIssues.length}</b>
              </div>
            </div>
          )}

          {htmlImport.preview?.metadata && (
            <p className="section-subtitle" style={{ marginTop: 10 }}>
              <strong>
                {htmlImport.preview.metadata.examGroup ||
                  "Exam group not detected"}
              </strong>
              {" · "}
              {htmlImport.preview.metadata.dateText || "Date not detected"}
              {" · "}
              {htmlImport.preview.metadata.shift || "Shift not detected"}
              {htmlImport.sourceLabel && (
                <>
                  {" · Source: "}
                  <span
                    title={htmlImport.sourceLabel}
                    style={{
                      display: "inline-block",
                      maxWidth: "200px",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      verticalAlign: "bottom",
                    }}
                  >
                    {htmlImport.sourceLabel}
                  </span>
                </>
              )}
              {htmlImport.preview.questionIssues.length > 0 && (
                <>
                  {" · "}
                  {htmlImport.preview.questionIssues.length} question(s) contain
                  structural issues and will be flagged for review.
                </>
              )}
            </p>
          )}

          <div className="button-row manual-action-row">
            <button
              type="button"
              className="button primary"
              onClick={htmlImport.onSubmit}
              disabled={
                dbBusy || !htmlImport.hasHtml || !htmlImport.paperId.trim()
              }
            >
              {dbBusy ? "Importing…" : "Import questions"}
            </button>
            {onCancel && (
              <button
                type="button"
                className="button outline"
                onClick={onCancel}
                disabled={dbBusy}
              >
                Cancel
              </button>
            )}
          </div>
          <p className="fineprint">
            The parser supports the common TCS iON / Digialm response-sheet
            layout. Embedded images are stored locally; linked Digialm images
            remain as full source URLs. Green official-answer markers are
            imported as source-key-verified.
          </p>
        </div>
      </div>
    );
  }

  if (mode === "manual" && manualPaper) {
    return (
      <div className="pi">
        {renderModeTabs()}
        <div className="manual-builder add-paper-tab-panel">
          <div className="manual-builder-heading">
            <div>
              <h3>Create a new paper</h3>
              <p>
                Enter the paper details first. You will add its questions
                individually after creating it.
              </p>
            </div>
          </div>

          <div className="manual-form-grid">
            <label>
              Paper ID <span className="required-mark">*</span>
              <input
                type="text"
                value={manualPaper.form.id}
                onChange={(e) =>
                  manualPaper.onFormChange((p) => ({
                    ...p,
                    id: e.target.value,
                  }))
                }
                placeholder="RRB-JE-2024-S1"
                maxLength={80}
              />
              <small>Use letters, numbers, hyphens, or underscores.</small>
            </label>

            <label>
              Exam date
              <input
                type="date"
                value={manualPaper.form.date}
                onChange={(e) =>
                  manualPaper.onFormChange((p) => ({
                    ...p,
                    date: e.target.value,
                  }))
                }
              />
            </label>

            <label>
              Shift
              <input
                type="text"
                value={manualPaper.form.shift}
                onChange={(e) =>
                  manualPaper.onFormChange((p) => ({
                    ...p,
                    shift: e.target.value,
                  }))
                }
                placeholder="Shift 1 / 09:00–10:30"
              />
            </label>

            <label>
              Source PDF filename
              <input
                type="text"
                value={manualPaper.form.paperFile}
                onChange={(e) =>
                  manualPaper.onFormChange((p) => ({
                    ...p,
                    paperFile: e.target.value,
                  }))
                }
                placeholder="rrb-je-2024-shift-1.pdf"
              />
            </label>
          </div>

          {manualPaper.error && (
            <p className="pi-err" role="alert">
              {manualPaper.error}
            </p>
          )}

          <div className="button-row manual-action-row">
            <button
              type="button"
              className="button primary"
              onClick={manualPaper.onSubmit}
              disabled={dbBusy}
            >
              {dbBusy ? "Creating…" : "Create paper & add questions"}
            </button>
            {onCancel && (
              <button
                type="button"
                className="button outline"
                onClick={onCancel}
                disabled={dbBusy}
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pi">
      {renderModeTabs()}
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
        <small>Processed entirely in your browser — nothing is uploaded.</small>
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
          <button type="button" className="pi-btn" onClick={onCancel}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}