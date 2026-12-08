import { useEffect, useRef, useState } from "react";
import { useLibrary } from "../state/LibraryContext.jsx";
import { useConfirm, useToast } from "../ui/Feedback.jsx";
import Modal from "../ui/Modal.jsx";
import { Spinner } from "../ui/Primitives.jsx";
import { Database, Download, Trash2, Upload } from "../ui/icons.js";
import { downloadBundle, readBackupFile } from "../lib/bundle.js";
import { pluralize } from "../lib/format.js";

function Section({ title, children, tone }) {
  return (
    <section className={`panel ${tone === "danger" ? "danger-zone" : ""}`}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

export default function BackupPage() {
  const library = useLibrary();
  const toast = useToast();
  const confirm = useConfirm();
  const fileRef = useRef(null);
  const [includeHistory, setIncludeHistory] = useState(true);
  const [busy, setBusy] = useState("");
  const [draft, setDraft] = useState(null);
  const [conflict, setConflict] = useState("skip");
  const [storage, setStorage] = useState(null);
  const [persisted, setPersisted] = useState(null);

  useEffect(() => {
    (async () => {
      try {
        if (navigator.storage?.estimate) setStorage(await navigator.storage.estimate());
        if (navigator.storage?.persisted) setPersisted(await navigator.storage.persisted());
      } catch {
        /* storage info is optional */
      }
    })();
  }, []);

  const exportAll = async () => {
    setBusy("export");
    try {
      const counts = await downloadBundle({ includeHistory });
      toast.success(`Backup saved: ${pluralize(counts.papers, "paper")}, ${pluralize(counts.questions, "question")}, ${pluralize(counts.images, "image")}.`);
    } catch (error) {
      toast.error(error.message || "Export failed.");
    } finally {
      setBusy("");
    }
  };

  const chooseFile = async (file) => {
    setBusy("read");
    try {
      setDraft(await readBackupFile(file));
    } catch (error) {
      toast.error(error.message || "Could not read that file.");
    } finally {
      setBusy("");
    }
  };

  const commit = async () => {
    setBusy("import");
    try {
      const result = await library.importDraft(draft, { conflict });
      toast.success(
        `Imported ${pluralize(result.importedPapers.length, "paper")} (${pluralize(result.questionCount, "question")})` +
          (result.skippedPapers.length ? `; skipped ${result.skippedPapers.length} already in your library.` : "."),
      );
      setDraft(null);
    } catch (error) {
      toast.error(error.message || "Import failed.");
    } finally {
      setBusy("");
    }
  };

  const clearHistory = async () => {
    if (!(await confirm({ title: "Delete all exam history?", message: "Every saved attempt and its analytics will be removed. Papers and questions are not affected.", confirmLabel: "Delete history", tone: "danger" }))) return;
    try {
      await library.clearHistory();
      toast.success("Exam history cleared.");
    } catch (error) {
      toast.error(error.message);
    }
  };

  const deleteEverything = async () => {
    if (!(await confirm({ title: "Erase everything?", message: "All papers, questions, images, subjects and exam history on this device will be permanently deleted. This cannot be undone — export a backup first.", confirmLabel: "Erase all data", tone: "danger" }))) return;
    try {
      await library.deleteEverything();
      toast.success("All data erased.");
    } catch (error) {
      toast.error(error.message);
    }
  };

  const requestPersistence = async () => {
    try {
      const granted = await navigator.storage.persist();
      setPersisted(granted);
      granted ? toast.success("Storage protected from automatic cleanup.") : toast.info("Your browser declined. Keep regular backups instead.");
    } catch {
      toast.info("This browser does not support persistent storage.");
    }
  };

  const clashing = draft ? draft.papers.filter((p) => library.papers.some((x) => x.id.toLowerCase() === String(p.id).toLowerCase())) : [];
  const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

  return (
    <div className="page page-narrow">
      <header className="page-head">
        <div>
          <h1>Backup &amp; data</h1>
          <p className="muted">Everything is stored privately in this browser. Back it up to move devices or stay safe.</p>
        </div>
      </header>

      <Section title="Export">
        <p className="muted">Download all papers, questions, images and subjects as one backup file.</p>
        <label className="check-row">
          <input type="checkbox" checked={includeHistory} onChange={(e) => setIncludeHistory(e.target.checked)} />
          <span>Include exam history</span>
        </label>
        <button type="button" className="btn btn-primary" onClick={exportAll} disabled={!library.papers.length || busy === "export"}>
          {busy === "export" ? <><Spinner /> Preparing…</> : <><Download size={16} /> Download backup</>}
        </button>
        {!library.papers.length && <p className="muted small">Add a paper first.</p>}
        <p className="muted small">To export a single paper, use <strong>More → Export backup</strong> on its card.</p>
      </Section>

      <Section title="Import">
        <p className="muted">Restore a PYPA backup, or bring in an older questions.json / ZIP file. To add a new paper from a response sheet or PDF, use <strong>Add paper</strong>.</p>
        <input ref={fileRef} type="file" hidden accept=".zip,.json,application/zip,application/json"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) chooseFile(f); }} />
        <button type="button" className="btn" onClick={() => fileRef.current?.click()} disabled={busy === "read"}>
          {busy === "read" ? <><Spinner /> Reading…</> : <><Upload size={16} /> Choose backup file</>}
        </button>
      </Section>

      <Section title="Storage">
        <p className="muted">
          {storage?.usage != null
            ? <>Using about <strong>{mb(storage.usage)}</strong>{storage.quota ? <> of roughly {mb(storage.quota)} available.</> : "."}</>
            : "Storage details are not available in this browser."}
        </p>
        {persisted === false && (
          <>
            <p className="muted small">Browsers may clear site data when disk space is low. Ask for protection, and still keep backups.</p>
            <button type="button" className="btn" onClick={requestPersistence}><Database size={16} /> Protect my data</button>
          </>
        )}
        {persisted === true && <p className="muted small">Your data is protected from automatic cleanup.</p>}
      </Section>

      <Section title="Danger zone" tone="danger">
        <div className="danger-row">
          <div><strong>Delete exam history</strong><p className="muted small">Removes all attempts and analytics. Keeps papers.</p></div>
          <button type="button" className="btn btn-danger-quiet" onClick={clearHistory}><Trash2 size={15} /> Delete history</button>
        </div>
        <div className="danger-row">
          <div><strong>Erase everything</strong><p className="muted small">Removes all data stored by PYPA on this device.</p></div>
          <button type="button" className="btn btn-danger" onClick={deleteEverything}><Trash2 size={15} /> Erase all data</button>
        </div>
      </Section>

      {draft && (
        <Modal size="md" title="Restore from file" onClose={() => setDraft(null)} dismissible={busy !== "import"}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setDraft(null)} disabled={busy === "import"}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={commit} disabled={busy === "import"}>{busy === "import" ? "Importing…" : "Import"}</button>
            </>
          }>
          <p>
            This file contains <strong>{pluralize(draft.papers.length, "paper")}</strong>, <strong>{pluralize(draft.questions.length, "question")}</strong>
            {draft.imageEntries.length ? <> and <strong>{pluralize(draft.imageEntries.length, "image")}</strong></> : null}
            {draft.attempts.length ? <>, plus <strong>{pluralize(draft.attempts.length, "exam attempt")}</strong></> : null}.
          </p>
          <ul className="plain-list">
            {draft.papers.map((p) => (
              <li key={p.id}>
                <span>{p.title || p.id}</span>
                {clashing.includes(p) && <span className="chip chip-warn">Already in library</span>}
              </li>
            ))}
          </ul>
          {draft.warnings.map((w) => <p key={w} className="muted small">{w}</p>)}
          {clashing.length > 0 && (
            <fieldset className="radio-group">
              <legend>For papers already in your library</legend>
              <label className="check-row"><input type="radio" name="c" checked={conflict === "skip"} onChange={() => setConflict("skip")} /><span>Skip them</span></label>
              <label className="check-row"><input type="radio" name="c" checked={conflict === "replace"} onChange={() => setConflict("replace")} /><span>Replace their questions and images (history is kept)</span></label>
            </fieldset>
          )}
        </Modal>
      )}
    </div>
  );
}
