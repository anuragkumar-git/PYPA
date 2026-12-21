import { useMemo, useState } from "react";
import Modal from "../../ui/Modal.jsx";
import { Chip, Field, Stat } from "../../ui/Primitives.jsx";
import { useToast } from "../../ui/Feedback.jsx";
import { useLibrary } from "../../state/LibraryContext.jsx";
import { AlertTriangle, Check, Copy, Save, Trash2 } from "../../ui/icons.js";
import { sortByNumber } from "../../lib/schema.js";
import { pluralize } from "../../lib/format.js";
import {
  buildSyllabusRequestPrompt,
  buildTagPrompt,
  chunkQuestions,
  isUntaggedTopic,
  loadLastSyllabusId,
  loadSyllabi,
  matchTags,
  newSyllabusId,
  parseSyllabus,
  parseTagReply,
  rememberSyllabusId,
  saveSyllabi,
  syllabusStats,
  updateForRow,
} from "../../lib/syllabus.js";

const NEW = "__new__";
const STEPS = ["Syllabus", "Prompts", "Review"];
const STATUS_LABEL = {
  ok: ["Matched", "ok"],
  "subject-only": ["Subject only", "warn"],
  "unknown-topic": ["Topic not in syllabus", "bad"],
  unknown: ["Not in syllabus", "bad"],
  missing: ["No answer", "bad"],
};

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const snippet = (q) => {
  const text = (q.question || String(q.questionHtml || "").replace(/<[^>]+>/g, " ") || q.translations?.gu?.question || "")
    .replace(/\s+/g, " ")
    .trim();
  const clipped = text.length > 80 ? `${text.slice(0, 79)}…` : text;
  return clipped || "(image question)";
};

/** Tag a paper's questions with subjects and topics from a saved syllabus, using any AI chat tool. */
export default function TagTopicsDialog({ paper, onClose }) {
  const library = useLibrary();
  const toast = useToast();

  const allQuestions = useMemo(() => sortByNumber(library.questionsByPaper.get(paper.id) || []), [library.questionsByPaper, paper.id]);

  const [step, setStep] = useState(0);

  /* ---- step 1: syllabus ---- */
  const [syllabi, setSyllabi] = useState(loadSyllabi);
  const [selectedId, setSelectedId] = useState(() => {
    const last = loadLastSyllabusId();
    const list = loadSyllabi();
    return list.find((s) => s.id === last)?.id || list[0]?.id || NEW;
  });
  const selected = syllabi.find((s) => s.id === selectedId) || null;
  const [name, setName] = useState(selected?.name || "");
  const [text, setText] = useState(selected?.text || "");
  const parsed = useMemo(() => parseSyllabus(text), [text]);
  const stats = syllabusStats(parsed.subjects);
  const dirty = !selected || selected.name !== name.trim() || selected.text !== text;
  const canSave = Boolean(name.trim()) && stats.subjects > 0;

  const choose = (id) => {
    const next = syllabi.find((s) => s.id === id);
    setSelectedId(id);
    setName(next?.name || "");
    setText(next?.text || "");
  };

  const save = () => {
    const id = selected ? selected.id : newSyllabusId();
    const record = { id, name: name.trim(), text };
    const next = selected ? syllabi.map((s) => (s.id === id ? record : s)) : [...syllabi, record];
    if (!saveSyllabi(next)) {
      toast.error("Your browser would not save the syllabus (storage is blocked or full).");
      return null;
    }
    setSyllabi(next);
    setSelectedId(id);
    rememberSyllabusId(id);
    return record;
  };

  const remove = () => {
    if (!selected) return;
    const next = syllabi.filter((s) => s.id !== selected.id);
    saveSyllabi(next);
    setSyllabi(next);
    choose(next[0]?.id || NEW);
    toast.info("Syllabus deleted.");
  };

  /* ---- step 2: prompts ---- */
  const [chunkSize, setChunkSize] = useState(40);
  const [onlyUntagged, setOnlyUntagged] = useState(false);
  const [copied, setCopied] = useState(() => new Set());
  const [manual, setManual] = useState(null);
  const [reply, setReply] = useState("");
  const [active, setActive] = useState(null); // the syllabus the prompts were built from

  const targets = useMemo(
    () => (onlyUntagged ? allQuestions.filter((q) => isUntaggedTopic(q.topic)) : allQuestions),
    [allQuestions, onlyUntagged],
  );
  const chunks = useMemo(() => chunkQuestions(targets, chunkSize), [targets, chunkSize]);
  const activeSubjects = useMemo(() => (active ? parseSyllabus(active.text).subjects : []), [active]);

  const promptFor = (index) =>
    buildTagPrompt({
      syllabusName: active.name,
      subjects: activeSubjects,
      questions: chunks[index],
      part: index + 1,
      parts: chunks.length,
    });

  const copy = async (key, body, label) => {
    if (await copyText(body)) {
      setCopied((s) => new Set(s).add(key));
      setManual(null);
      toast.success(`${label} copied. Paste it into your AI chat.`);
    } else {
      setManual({ label, body });
      toast.info("Couldn't use the clipboard. Copy the text from the box below.");
    }
  };

  const goPrompts = () => {
    const record = dirty ? save() : selected;
    if (!record) return;
    rememberSyllabusId(record.id);
    setActive(record);
    setCopied(new Set());
    setStep(1);
  };

  /* ---- step 3: review ---- */
  const [rows, setRows] = useState([]);
  const [updateSubject, setUpdateSubject] = useState(true);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [busy, setBusy] = useState(false);

  const goReview = () => {
    const matched = matchTags(parseTagReply(reply), activeSubjects, targets);
    if (matched.every((r) => r.status === "missing")) {
      toast.error("No tags found in that reply. Paste the JSON the AI returned.");
      return;
    }
    setRows(matched.map((r) => ({ ...r, apply: r.status === "ok" || r.status === "subject-only" })));
    setStep(2);
  };

  const patchRow = (id, patch) => setRows((list) => list.map((r) => (r.question.id === id ? { ...r, ...patch } : r)));
  const editSubject = (row, subject) => {
    const topics = activeSubjects.find((s) => s.name === subject)?.topics || [];
    const topic = topics.includes(row.topic) ? row.topic : "";
    patchRow(row.question.id, { subject, topic, apply: Boolean(subject), edited: true });
  };

  const updates = useMemo(
    () => rows.map((r) => (r.apply ? updateForRow(r, { updateSubject }) : null)).filter(Boolean),
    [rows, updateSubject],
  );

  const sections = useMemo(() => {
    const change = new Map(updates.map((u) => [u.id, u.subject]));
    const count = (pick) => {
      const map = new Map();
      allQuestions.forEach((q) => {
        const key = pick(q) || "General";
        map.set(key, (map.get(key) || 0) + 1);
      });
      return [...map];
    };
    return { before: count((q) => q.subject), after: count((q) => change.get(q.id) ?? q.subject) };
  }, [updates, allQuestions]);
  const sectionsChanged =
    JSON.stringify([...sections.before].sort()) !== JSON.stringify([...sections.after].sort());

  const counts = rows.reduce(
    (acc, r) => ({ ...acc, [r.status]: (acc[r.status] || 0) + 1 }),
    { ok: 0 },
  );
  const attention = rows.length - counts.ok;
  const shownRows = onlyIssues ? rows.filter((r) => r.status !== "ok" || r.edited) : rows;
  const subjectMismatch =
    !updateSubject && rows.some((r) => r.subject && r.apply && !updateForRow(r, { updateSubject }) && r.topic);

  const apply = async () => {
    if (!updates.length) return;
    setBusy(true);
    try {
      const n = await library.tagQuestions(updates);
      toast.success(`Tagged ${pluralize(n, "question")}.`);
      onClose();
    } catch (error) {
      toast.error(error.message || "Could not save the tags.");
      setBusy(false);
    }
  };

  /* ---- render ---- */
  const footer =
    step === 0 ? (
      <>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={!canSave || !allQuestions.length} onClick={goPrompts}>
          Next: build prompts
        </button>
      </>
    ) : step === 1 ? (
      <>
        <button type="button" className="btn" onClick={() => setStep(0)}>Back</button>
        <button type="button" className="btn btn-primary" disabled={!reply.trim()} onClick={goReview}>
          Next: review tags
        </button>
      </>
    ) : (
      <>
        <button type="button" className="btn" disabled={busy} onClick={() => setStep(1)}>Back</button>
        <button type="button" className="btn btn-primary" disabled={busy || !updates.length} onClick={apply}>
          {busy ? "Saving…" : `Apply ${pluralize(updates.length, "change")}`}
        </button>
      </>
    );

  return (
    <Modal
      size="xl"
      title={`Tag subjects & topics · ${paper.displayTitle || paper.title || paper.id}`}
      description="Uses a syllabus you save here and any AI chat tool. Nothing leaves your browser unless you paste it."
      onClose={onClose}
      dismissible={!busy}
      footer={footer}
    >
      <ol className="tag-steps" aria-label="Steps">
        {STEPS.map((label, i) => (
          <li key={label} className={i === step ? "is-current" : i < step ? "is-done" : ""} aria-current={i === step ? "step" : undefined}>
            <span>{i < step ? <Check size={12} /> : i + 1}</span> {label}
          </li>
        ))}
      </ol>

      {step === 0 && (
        <div className="form-stack">
          {!allQuestions.length && (
            <div className="callout callout-warn"><AlertTriangle size={16} /> This paper has no questions to tag yet.</div>
          )}
          <div className="form-row">
            <Field label="Syllabus">
              {(id) => (
                <select id={id} value={selectedId} onChange={(e) => choose(e.target.value)}>
                  {syllabi.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  <option value={NEW}>+ New syllabus…</option>
                </select>
              )}
            </Field>
            <Field label="Name" hint="For example “RRB JE” or “SSC CGL Tier 1”.">
              {(id) => <input id={id} value={name} maxLength={80} placeholder="Exam name" onChange={(e) => setName(e.target.value)} />}
            </Field>
          </div>

          <Field
            label="Subjects and topics"
            hint="One subject per line, with its topics on bullet lines below it (or “Subject: topic, topic” on one line)."
          >
            {(id) => (
              <textarea
                id={id}
                rows={12}
                value={text}
                spellCheck={false}
                placeholder={"Mathematics\n- Number System\n- Percentage\n- Time and Work\nGeneral Awareness\n- History\n- Polity"}
                onChange={(e) => setText(e.target.value)}
              />
            )}
          </Field>

          <div className="chip-row">
            <Chip tone={stats.subjects ? "ok" : "neutral"}>{pluralize(stats.subjects, "subject")}</Chip>
            <Chip tone={stats.topics ? "ok" : "neutral"}>{pluralize(stats.topics, "topic")}</Chip>
            {parsed.warnings.slice(0, 3).map((w) => <Chip key={w} tone="warn">{w}</Chip>)}
          </div>

          <div className="form-actions" style={{ justifyContent: "flex-start", flexWrap: "wrap" }}>
            <button type="button" className="btn" disabled={!canSave || !dirty} onClick={() => save() && toast.success("Syllabus saved.")}>
              <Save size={15} /> Save syllabus
            </button>
            {selected && (
              <button type="button" className="btn btn-danger-quiet" onClick={remove}>
                <Trash2 size={15} /> Delete
              </button>
            )}
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => copy("syllabus-request", buildSyllabusRequestPrompt(name.trim() || paper.displayTitle || paper.title), "Syllabus request")}
            >
              <Copy size={15} /> No syllabus? Copy a prompt that asks an AI to write one
            </button>
          </div>
          {manual && manual.label === "Syllabus request" && <ManualCopy manual={manual} />}
          <p className="muted small">
            AI-written syllabi can be wrong or incomplete, so compare them with the official notification before relying on them.
            Saved syllabi stay in this browser; keep a copy of the text if you clear site data.
          </p>
        </div>
      )}

      {step === 1 && active && (
        <div className="form-stack">
          <p className="muted small">
            Syllabus: <strong>{active.name}</strong> · {pluralize(targets.length, "question")} to tag.
            Copy each prompt into an AI chat (ChatGPT, Gemini, Claude, …), then paste its reply below.
          </p>

          <div className="form-row">
            <Field label="Questions per prompt" hint="Smaller prompts are more reliable on free plans.">
              {(id) => (
                <select id={id} value={chunkSize} onChange={(e) => { setChunkSize(Number(e.target.value)); setCopied(new Set()); }}>
                  {[20, 30, 40, 60, 100].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              )}
            </Field>
            <label className="check-row" style={{ alignSelf: "end" }}>
              <input type="checkbox" checked={onlyUntagged} onChange={(e) => { setOnlyUntagged(e.target.checked); setCopied(new Set()); }} />
              <span>Only questions without a real topic yet</span>
            </label>
          </div>

          {!targets.length ? (
            <div className="callout callout-warn"><AlertTriangle size={16} /> Every question already has a topic. Untick the box to retag them.</div>
          ) : (
            <div className="tag-prompts">
              {chunks.map((chunk, i) => {
                const label = chunks.length > 1 ? `Prompt ${i + 1} of ${chunks.length}` : "Prompt";
                return (
                  <button
                    key={`${i}-${chunkSize}-${onlyUntagged}`}
                    type="button"
                    className={`btn ${copied.has(i) ? "btn-active" : ""}`}
                    onClick={() => copy(i, promptFor(i), label)}
                  >
                    {copied.has(i) ? <Check size={15} /> : <Copy size={15} />}
                    {label} · Q{chunk[0].questionNumber}–{chunk[chunk.length - 1].questionNumber}
                  </button>
                );
              })}
            </div>
          )}
          {manual && manual.label !== "Syllabus request" && <ManualCopy manual={manual} />}

          <Field
            label="AI reply"
            hint={
              chunks.length > 1
                ? "Paste every reply here, one after another. They are combined automatically."
                : "Paste the JSON the AI returns. Extra text around it is fine."
            }
          >
            {(id) => (
              <textarea
                id={id}
                rows={9}
                value={reply}
                spellCheck={false}
                placeholder={'[{"n": 1, "subject": "Mathematics", "topic": "Percentage"}, …]'}
                onChange={(e) => setReply(e.target.value)}
              />
            )}
          </Field>
          <p className="muted small">
            Questions that are only an image can't be read by the AI from text. Attach their images in the chat, or fix them by hand in the next step.
          </p>
        </div>
      )}

      {step === 2 && (
        <div className="form-stack">
          <div className="stat-row">
            <Stat label="Questions" value={rows.length} />
            <Stat label="Matched" value={counts.ok} tone="ok" />
            <Stat label="Need a look" value={attention} tone={attention ? "warn" : undefined} />
            <Stat label="Will change" value={updates.length} tone="ok" />
          </div>

          <div className="tag-options">
            <label className="check-row">
              <input type="checkbox" checked={updateSubject} onChange={(e) => setUpdateSubject(e.target.checked)} />
              <span>Also set each question’s subject from the syllabus</span>
            </label>
            <label className="check-row">
              <input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} />
              <span>Show only questions that need a look</span>
            </label>
          </div>

          {updateSubject && sectionsChanged && (
            <div className="callout callout-warn">
              <AlertTriangle size={16} />
              <span>
                Exam sections follow the subject, so new attempts will use:{" "}
                {sections.after.map(([n, c]) => `${n} (${c})`).join(", ")}.
                {" "}Now: {sections.before.map(([n, c]) => `${n} (${c})`).join(", ")}. Past attempts keep their old sections.
              </span>
            </div>
          )}
          {subjectMismatch && (
            <div className="callout callout-warn">
              <AlertTriangle size={16} />
              <span>Some answers were skipped because their subject differs from the paper’s current subject. Tick “Also set each question’s subject” to use them.</span>
            </div>
          )}

          <div className="table-wrap tag-table">
            <table className="table">
              <thead>
                <tr><th>Apply</th><th>#</th><th>Question</th><th>Now</th><th>New subject / topic</th></tr>
              </thead>
              <tbody>
                {shownRows.map((r) => {
                  const [label, tone] = r.edited ? ["Edited", "ok"] : STATUS_LABEL[r.status];
                  const topics = activeSubjects.find((s) => s.name === r.subject)?.topics || [];
                  return (
                    <tr key={r.question.id}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Apply to question ${r.question.questionNumber}`}
                          checked={r.apply}
                          disabled={!r.subject}
                          onChange={(e) => patchRow(r.question.id, { apply: e.target.checked })}
                        />
                      </td>
                      <td>{r.question.questionNumber}</td>
                      <td className="tag-q">{snippet(r.question)}</td>
                      <td className="muted small">
                        {r.question.subject || "—"}
                        {r.question.topic ? ` › ${r.question.topic}` : ""}
                      </td>
                      <td>
                        <div className="tag-pick">
                          <select aria-label="Subject" value={r.subject} onChange={(e) => editSubject(r, e.target.value)}>
                            <option value="">— none —</option>
                            {activeSubjects.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
                          </select>
                          <select
                            aria-label="Topic"
                            value={r.topic}
                            disabled={!r.subject}
                            onChange={(e) => patchRow(r.question.id, { topic: e.target.value, apply: Boolean(r.subject), edited: true })}
                          >
                            <option value="">— none —</option>
                            {topics.map((t) => <option key={t} value={t}>{t}</option>)}
                          </select>
                          <Chip tone={tone}>{label}</Chip>
                          {!r.edited && (r.status === "unknown" || r.status === "unknown-topic") && (r.aiSubject || r.aiTopic) && (
                            <small className="muted">AI said: {[r.aiSubject, r.aiTopic].filter(Boolean).join(" › ")}</small>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            Only subject and topic are changed. Answers, images and exam history are untouched. Topic names are added to your Subjects &amp; topics list as needed.
          </p>
        </div>
      )}
    </Modal>
  );
}

function ManualCopy({ manual }) {
  return (
    <Field label={`${manual.label} (select all and copy)`}>
      {(id) => (
        <textarea id={id} rows={8} readOnly value={manual.body} onFocus={(e) => e.target.select()} />
      )}
    </Field>
  );
}
