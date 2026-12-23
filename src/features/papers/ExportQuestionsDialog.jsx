import { useState } from "react";
import { useLibrary } from "../../state/LibraryContext.jsx";
import { useToast } from "../../ui/Feedback.jsx";
import Modal from "../../ui/Modal.jsx";
import { Spinner } from "../../ui/Primitives.jsx";
import { Download } from "../../ui/icons.js";
import { downloadQuestions, topicKey } from "../../lib/questionExport.js";
import { pluralize } from "../../lib/format.js";

const toggled = (set, keys, on) => {
  const next = new Set(set);
  keys.forEach((k) => (on ? next.add(k) : next.delete(k)));
  return next;
};

function Check({ label, checked, partial = false, onChange, indent }) {
  return (
    <label className="check-row" style={indent ? { marginLeft: 26 } : undefined}>
      <input type="checkbox" checked={checked} ref={(el) => el && (el.indeterminate = partial)} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

const listStyle = { display: "grid", gap: 8, maxHeight: "30vh", overflowY: "auto", margin: "8px 0 16px" };

/** Pick papers (one, several or all), then subjects/topics, then download. */
export default function ExportQuestionsDialog({ paperId = null, onClose }) {
  const library = useLibrary();
  const toast = useToast();
  const allIds = library.paperList.map((p) => p.id);
  const [paperIds, setPaperIds] = useState(() => new Set(paperId ? [paperId] : allIds));
  const [picked, setPicked] = useState(() => new Set()); // topic keys; empty = everything
  const [format, setFormat] = useState("md");
  const [lang, setLang] = useState("en");
  const [answers, setAnswers] = useState(true);
  const [notes, setNotes] = useState(true);
  const [busy, setBusy] = useState(false);

  const pool = library.questions.filter((q) => paperIds.has(q.paperId));
  const subjects = new Map(); // subject -> Map(topicKey -> { topic, count })
  for (const q of pool) {
    const topics = subjects.get(q.subject || "") || new Map();
    const key = topicKey(q);
    topics.set(key, { topic: q.topic || "", count: (topics.get(key)?.count || 0) + 1 });
    subjects.set(q.subject || "", topics);
  }
  // Ignore picks that no longer exist after the paper selection changed.
  const active = new Set([...subjects.values()].flatMap((t) => [...t.keys()]).filter((k) => picked.has(k)));
  const stale = picked.size > 0 && active.size === 0;
  const matches = stale ? [] : active.size ? pool.filter((q) => active.has(topicKey(q))) : pool;

  const run = async () => {
    setBusy(true);
    try {
      const result = await downloadQuestions({ questions: matches, papers: library.paperList, format, lang, answers, notes });
      toast.success(`Exported ${pluralize(result.questions, "question")}.${result.missing ? ` ${pluralize(result.missing, "image")} could not be found.` : ""}`);
      onClose();
    } catch (error) {
      toast.error(error.message || "Export failed.");
      setBusy(false);
    }
  };

  return (
    <Modal
      size="md"
      title="Export questions"
      description="Choose papers and topics. Leave all topics unticked to export every question."
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-primary" onClick={run} disabled={busy || !matches.length}>
          {busy ? <Spinner /> : <Download size={16} />} Export {pluralize(matches.length, "question")}
        </button>
      }
    >
      <strong>Papers ({paperIds.size} of {allIds.length})</strong>
      <div style={listStyle}>
        <Check label="All papers" checked={paperIds.size === allIds.length} partial={paperIds.size > 0 && paperIds.size < allIds.length}
          onChange={(on) => setPaperIds(new Set(on ? allIds : []))} />
        {library.paperList.map((p) => (
          <Check key={p.id} indent label={[p.displayTitle, p.shift].filter(Boolean).join(" · ")} checked={paperIds.has(p.id)}
            onChange={(on) => setPaperIds(toggled(paperIds, [p.id], on))} />
        ))}
      </div>

      <strong>Subjects &amp; topics</strong>
      {picked.size > 0 && (
        <button type="button" className="link-btn" style={{ marginLeft: 12 }} onClick={() => setPicked(new Set())}>Clear</button>
      )}
      <div style={listStyle}>
        {[...subjects].sort(([a], [b]) => a.localeCompare(b)).map(([subject, topics]) => {
          const keys = [...topics.keys()];
          const on = keys.filter((k) => active.has(k)).length;
          const total = [...topics.values()].reduce((sum, t) => sum + t.count, 0);
          return (
            <div key={subject} style={{ display: "grid", gap: 8 }}>
              <Check label={<strong>{subject || "No subject"} ({total})</strong>} checked={on === keys.length} partial={on > 0 && on < keys.length}
                onChange={(v) => setPicked(toggled(active, keys, v))} />
              {[...topics].sort(([, a], [, b]) => a.topic.localeCompare(b.topic)).map(([key, t]) => (
                <Check key={key} indent label={`${t.topic || "No topic"} (${t.count})`} checked={active.has(key)}
                  onChange={(v) => setPicked(toggled(active, [key], v))} />
              ))}
            </div>
          );
        })}
        {!subjects.size && <p className="muted small">Select a paper with questions.</p>}
      </div>
      {stale && <p className="muted small">Your chosen topics aren’t in these papers. Use Clear or pick others.</p>}

      <div className="toolbar">
        <select aria-label="File format" value={format} onChange={(e) => setFormat(e.target.value)}>
          <option value="md">Markdown (best for AI chat)</option>
          <option value="json">JSON</option>
        </select>
        {pool.some((q) => q.translations?.gu) && (
          <select aria-label="Language" value={lang} onChange={(e) => setLang(e.target.value)}>
            <option value="en">Original</option>
            <option value="gu">ગુજરાતી where available</option>
          </select>
        )}
      </div>
      <Check label="Include correct answers" checked={answers} onChange={setAnswers} />
      <Check label="Include my explanations / notes" checked={notes} onChange={setNotes} />
    </Modal>
  );
}
