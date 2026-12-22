import { lazy, Suspense, useRef, useState } from "react";
import useUnsavedGuard from "../../ui/useUnsavedGuard.js";
import Modal from "../../ui/Modal.jsx";
import { Chip, Field, Segmented, Spinner } from "../../ui/Primitives.jsx";
import { useToast } from "../../ui/Feedback.jsx";
import {
  AlertTriangle,
  FileJson,
  FileText,
  Link2,
  Pencil,
  Upload,
} from "../../ui/icons.js";
import PaperDetailsForm from "./PaperDetailsForm.jsx";
import { useLibrary } from "../../state/LibraryContext.jsx";
import { readBackupFile } from "../../lib/bundle.js";
import {
  draftFromPdf,
  draftFromResponseSheet,
  fetchResponseSheet,
  summariseDraft,
} from "../../lib/importers.js";
import { MAX_IMPORT_BYTES } from "../../lib/constants.js";
import { formatExamDate, pluralize } from "../../lib/format.js";
import { uniquePaperId } from "../../lib/schema.js";

// pdf.js is large; only load it when the PDF method is opened.
const PaperImport = lazy(() => import("../../pdfImport/PaperImport.jsx"));

const METHODS = [
  {
    id: "sheet",
    label: "Response sheet",
    hint: "Digialm / TCS iON link or saved HTML",
    icon: Link2,
  },
  {
    id: "pdf",
    label: "PDF",
    hint: "Response sheet or bilingual answer key",
    icon: FileText,
  },
  {
    id: "backup",
    label: "Backup file",
    hint: "PYPA backup (.zip) or questions JSON",
    icon: FileJson,
  },
  {
    id: "manual",
    label: "Create manually",
    hint: "Start empty and add questions",
    icon: Pencil,
  },
];

function DropZone({ accept, onFile, busy, title, hint }) {
  const inputRef = useRef(null);
  const [over, setOver] = useState(false);
  return (
    <div
      className={`dropzone ${over ? "is-over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file) onFile(file);
      }}
    >
      <Upload size={22} />
      <strong>{title}</strong>
      <span className="muted small">{hint}</span>
      <input
        ref={inputRef}
        type="file"
        hidden
        accept={accept}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onFile(file);
        }}
      />
      <button
        type="button"
        className="btn"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
      >
        {busy ? (
          <>
            <Spinner /> Reading…
          </>
        ) : (
          "Choose file"
        )}
      </button>
    </div>
  );
}

function DraftPreview({
  draft,
  setDraft,
  existingIds,
  onBack,
  onCommit,
  busy,
}) {
  const summary = summariseDraft(draft);
  const single = draft.papers.length === 1 && draft.kind !== "bundle";
  const clashes = draft.papers.filter((p) =>
    existingIds.has(String(p.id).toLowerCase()),
  );
  const [conflict, setConflict] = useState("skip");
  const [includeHistory, setIncludeHistory] = useState(true);
  const paper = draft.papers[0];

  const patchPaper = (patch) =>
    setDraft({
      ...draft,
      papers: draft.papers.map((p, i) => (i === 0 ? { ...p, ...patch } : p)),
    });

  const sections = new Map();
  draft.questions.forEach((q) =>
    sections.set(
      q.subject || "General",
      (sections.get(q.subject || "General") || 0) + 1,
    ),
  );

  return (
    <div className="form-stack">
      <div className="stat-row">
        <div className="stat">
          <span className="stat-label">Papers</span>
          <strong className="stat-value">{summary.papers}</strong>
        </div>
        <div className="stat">
          <span className="stat-label">Questions</span>
          <strong className="stat-value">{summary.questions}</strong>
        </div>
        <div className="stat">
          <span className="stat-label">Images</span>
          <strong className="stat-value">{summary.images}</strong>
        </div>
        <div
          className={`stat ${summary.needsReview ? "stat-warn" : "stat-ok"}`}
        >
          <span className="stat-label">Need review</span>
          <strong className="stat-value">{summary.needsReview}</strong>
        </div>
      </div>

      {single && (
        <>
          <Field label="Title" required>
            {(id) => (
              <input
                id={id}
                value={paper.title}
                maxLength={140}
                onChange={(e) => patchPaper({ title: e.target.value })}
              />
            )}
          </Field>
          <div className="form-row">
            <Field label="Exam date">
              {(id) => (
                <input
                  id={id}
                  type="date"
                  value={paper.date || ""}
                  onChange={(e) => patchPaper({ date: e.target.value })}
                />
              )}
            </Field>
            <Field label="Shift / time">
              {(id) => (
                <input
                  id={id}
                  value={paper.shift || ""}
                  onChange={(e) => patchPaper({ shift: e.target.value })}
                />
              )}
            </Field>
          </div>
        </>
      )}

      {!single && (
        <ul className="plain-list">
          {draft.papers.map((p) => (
            <li key={p.id}>
              <span>
                <strong>{p.title || p.id}</strong>
                {p.date ? (
                  <span className="muted"> · {formatExamDate(p.date)}</span>
                ) : null}
              </span>
              <span className="chip-row">
                <Chip>
                  {pluralize(
                    draft.questions.filter((q) => q.paperId === p.id).length,
                    "question",
                  )}
                </Chip>
                {existingIds.has(String(p.id).toLowerCase()) && (
                  <Chip tone="warn">Already in library</Chip>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      {single && sections.size > 0 && (
        <div className="chip-row">
          {[...sections].map(([name, count]) => (
            <Chip key={name}>
              {name} · {count}
            </Chip>
          ))}
        </div>
      )}

      {draft.warnings.map((warning) => (
        <div className="callout callout-warn" key={warning}>
          <AlertTriangle size={16} /> {warning}
        </div>
      ))}
      {summary.needsReview > 0 && (
        <p className="muted small">
          Flagged questions are kept but stay out of exams until you review them
          in the paper’s question list.
        </p>
      )}

      {clashes.length > 0 && (
        <fieldset className="radio-group">
          <legend>
            {pluralize(clashes.length, "paper")} already in your library
          </legend>
          <label className="check-row">
            <input
              type="radio"
              name="conflict"
              checked={conflict === "skip"}
              onChange={() => setConflict("skip")}
            />
            <span>Skip them (keep what you have)</span>
          </label>
          <label className="check-row">
            <input
              type="radio"
              name="conflict"
              checked={conflict === "replace"}
              onChange={() => setConflict("replace")}
            />
            <span>
              Replace their questions and images (exam history is kept)
            </span>
          </label>
        </fieldset>
      )}
      {summary.attempts > 0 && (
        <label className="check-row">
          <input
            type="checkbox"
            checked={includeHistory}
            onChange={(e) => setIncludeHistory(e.target.checked)}
          />
          <span>
            Also restore {pluralize(summary.attempts, "exam attempt")}
          </span>
        </label>
      )}

      <div className="form-actions">
        <button type="button" className="btn" onClick={onBack} disabled={busy}>
          Back
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || (single && !paper.title.trim())}
          onClick={() => onCommit({ conflict, includeHistory })}
        >
          {busy
            ? "Importing…"
            : `Import ${pluralize(summary.questions, "question")}`}
        </button>
      </div>
    </div>
  );
}

/** The single entry point for adding papers, whatever the source. */
export default function AddPaperDialog({
  initialMethod = "sheet",
  onClose,
  onAdded,
}) {
  const library = useLibrary();
  const toast = useToast();
  const [method, setMethod] = useState(initialMethod);
  const [sheetMode, setSheetMode] = useState("url");
  const [url, setUrl] = useState("");
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pdfPhase, setPdfPhase] = useState("idle"); // reported by the PDF reader
  const [manualDirty, setManualDirty] = useState(false);

  // Anything the person has put effort into: a loaded draft, a PDF being read or reviewed, typed paper details.
  const pdfWorking = method === "pdf" && (pdfPhase === "working" || pdfPhase === "review");
  const pdfSaving = method === "pdf" && pdfPhase === "saving";
  const hasWork = !busy && !pdfSaving && (Boolean(draft) || pdfWorking || (method === "manual" && manualDirty));
  const confirmClose = useUnsavedGuard(hasWork, {
    title: "Close without importing?",
    message: () =>
      pdfWorking && pdfPhase === "working"
        ? "The PDF is still being read. Closing now stops it and nothing will be imported."
        : pdfWorking
          ? "The questions read from this PDF, and any answers you corrected, will not be imported."
          : draft
            ? "The paper you loaded has not been imported yet."
            : "The paper details you typed have not been saved.",
    confirmLabel: "Close",
    cancelLabel: "Keep working",
  });
  const requestClose = async () => {
    if (await confirmClose()) onClose();
  };

  // Fills the link box from the clipboard. Browsers only allow this on a user click (HTTPS / localhost) and may
  // ask for permission, so failures fall back to a hint instead of breaking the form.
  const pasteUrl = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text)
        return toast.info(
          "The clipboard is empty. Copy the response-sheet link first.",
        );
      setUrl(text);
      setError("");
    } catch {
      setError(
        "Couldn't read the clipboard. Allow clipboard access, or paste with Ctrl+V / long-press.",
      );
    }
  };

  const existingIds = new Set(
    library.papers.map((p) => String(p.id).toLowerCase()),
  );
  const existingList = library.papers.map((p) => p.id);

  const switchMethod = async (next) => {
    if (busy || pdfSaving || next === method) return;
    if (!(await confirmClose())) return;
    setManualDirty(false);
    setPdfPhase("idle");
    setMethod(next);
    setDraft(null);
    setError("");
  };

  const run = async (task) => {
    setBusy(true);
    setError("");
    try {
      setDraft(await task());
    } catch (e) {
      setError(e?.message || "Import failed.");
    } finally {
      setBusy(false);
    }
  };

  const fromUrl = (event) => {
    event.preventDefault();
    if (!url.trim()) return setError("Paste a response-sheet link.");
    return run(async () => {
      const { html, finalUrl } = await fetchResponseSheet(url);
      return draftFromResponseSheet(html, {
        existingPaperIds: existingList,
        sourceLabel: finalUrl,
      });
    });
  };

  const fromHtmlFile = (file) =>
    run(async () => {
      if (file.size > MAX_IMPORT_BYTES)
        throw new Error("This file exceeds the 100 MB limit.");
      return draftFromResponseSheet(await file.text(), {
        existingPaperIds: existingList,
        sourceLabel: file.name,
      });
    });

  const fromBackup = (file) => run(() => readBackupFile(file));

  const commit = async (options) => {
    setBusy(true);
    try {
      const result = await library.importDraft(draft, options);
      if (!result.importedPapers.length) {
        toast.info(
          "Nothing imported: those papers are already in your library.",
        );
        setBusy(false);
        return;
      }
      toast.success(
        `Imported ${pluralize(result.questionCount, "question")} into ${pluralize(result.importedPapers.length, "paper")}.`,
      );
      onAdded?.(result.importedPapers[0]);
      onClose();
    } catch (e) {
      setError(e?.message || "Import failed.");
      setBusy(false);
    }
  };

  const importPdf = async (extracted) => {
    const pdfDraft = draftFromPdf(extracted, {
      existingPaperIds: existingList,
    });
    const result = await library.importDraft(pdfDraft);
    toast.success(
      `Imported ${pluralize(result.questionCount, "question")} from the PDF.`,
    );
    onAdded?.(result.importedPapers[0]);
    onClose();
  };

  const createManual = async (values) => {
    setBusy(true);
    try {
      const id = uniquePaperId(values.title, existingList);
      const paper = await library.createPaper({
        id,
        ...values,
        source: "Created manually",
        importType: "manual",
      });
      toast.success("Paper created. Add your first question.");
      onAdded?.(paper.id, { addQuestion: true });
      onClose();
    } catch (e) {
      toast.error(e.message);
      setBusy(false);
    }
  };

  const active = METHODS.find((m) => m.id === method);

  return (
    <Modal
      size="lg"
      title="Add a paper"
      description="Choose how you want to bring the paper in."
      onClose={requestClose}
      dismissible={!busy && !pdfSaving}
    >
      <div className="add-paper">
        <nav className="method-list" aria-label="Import method">
          {METHODS.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`method ${method === m.id ? "is-active" : ""}`}
              aria-current={method === m.id}
              onClick={() => switchMethod(m.id)}
            >
              <m.icon size={18} />
              <span>
                <strong>{m.label}</strong>
                <small>{m.hint}</small>
              </span>
            </button>
          ))}
        </nav>

        <section className="method-panel" aria-label={active.label}>
          {error && (
            <div className="callout callout-danger" role="alert">
              <AlertTriangle size={16} /> {error}
            </div>
          )}

          {method === "sheet" && !draft && (
            <>
              <Segmented
                label="Response sheet source"
                value={sheetMode}
                onChange={(v) => {
                  setSheetMode(v);
                  setError("");
                }}
                options={[
                  { value: "url", label: "From link" },
                  { value: "html", label: "HTML file" },
                ]}
              />
              {sheetMode === "url" ? (
                <form className="form-stack" onSubmit={fromUrl}>
                  <Field
                    label="Response-sheet URL"
                    hint="Paste the Digialm link from your candidate response email."
                  >
                    {(id) => (
                      <div
                        style={{
                          display: "flex",
                          gap: 8,
                          alignItems: "stretch",
                        }}
                      >
                        <input
                          id={id}
                          type="url"
                          inputMode="url"
                          value={url}
                          autoFocus
                          style={{ flex: 1, minWidth: 0 }}
                          placeholder="https://…digialm.com/…/AssessmentQPHTMLMode1/…"
                          onChange={(e) => setUrl(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn"
                          onClick={pasteUrl}
                          disabled={busy}
                          title="Paste the link you copied"
                        >
                          Paste
                        </button>
                      </div>
                    )}
                  </Field>
                  <div className="form-actions">
                    <button
                      className="btn btn-primary"
                      type="submit"
                      disabled={busy}
                    >
                      {busy ? (
                        <>
                          <Spinner /> Fetching…
                        </>
                      ) : (
                        "Fetch response sheet"
                      )}
                    </button>
                  </div>
                </form>
              ) : (
                <DropZone
                  accept=".html,.htm,text/html"
                  onFile={fromHtmlFile}
                  busy={busy}
                  title="Drop the saved response-sheet HTML"
                  hint="Use “Save page as…” in your browser, then choose the file."
                />
              )}
            </>
          )}

          {method === "pdf" && (
            <Suspense
              fallback={
                <p className="muted">
                  <Spinner /> Loading PDF reader…
                </p>
              }
            >
              <PaperImport
                onImport={importPdf}
                onCancel={requestClose}
                onPhaseChange={setPdfPhase}
                confirmDiscard={confirmClose}
              />
            </Suspense>
          )}

          {method === "backup" && !draft && (
            <DropZone
              accept=".zip,.json,application/zip,application/json"
              onFile={fromBackup}
              busy={busy}
              title="Drop a PYPA backup or questions file"
              hint="Supports backups made by this app (.zip) and older questions.json / ZIP files."
            />
          )}

          {method === "manual" && (
            <>
              <p className="muted">
                Create an empty paper, then add questions one by one with the
                question editor.
              </p>
              <PaperDetailsForm
                submitLabel="Create paper"
                busy={busy}
                onSubmit={createManual}
                onDirtyChange={setManualDirty}
              />
            </>
          )}

          {draft && (method === "sheet" || method === "backup") && (
            <DraftPreview
              draft={draft}
              setDraft={setDraft}
              existingIds={existingIds}
              busy={busy}
              onBack={() => {
                setDraft(null);
                setError("");
              }}
              onCommit={commit}
            />
          )}
        </section>
      </div>
    </Modal>
  );
}
