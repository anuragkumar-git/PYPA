import { useEffect, useMemo, useRef, useState } from "react";
import Modal from "../../ui/Modal.jsx";
import { Chip, Field, Segmented, Stat } from "../../ui/Primitives.jsx";
import QuestionView from "../../components/QuestionView.jsx";
import { useToast } from "../../ui/Feedback.jsx";
import useUnsavedGuard from "../../ui/useUnsavedGuard.js";
import { clearTagDraft, loadTagDraft, saveTagDraft } from "../../lib/tagDraft.js";
import { useLibrary } from "../../state/LibraryContext.jsx";
import { AlertTriangle, Check, ChevronLeft, ChevronRight, Copy, Save, Trash2 } from "../../ui/icons.js";
import { LANGUAGES, hasTranslation, localizeQuestion } from "../../lib/language.js";
import { sortByNumber } from "../../lib/schema.js";
import { pluralize } from "../../lib/format.js";
import {
  buildSyllabusRequestPrompt,
  buildTagPrompt,
  chunkQuestions,
  isUntaggedTopic,
  loadLastSyllabusId,
  loadSyllabi,
  makeKeyOf,
  matchTags,
  newSyllabusId,
  parseSyllabus,
  parseTagReply,
  questionSnippet,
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

const defaultApply = (row) => row.status === "ok" || row.status === "subject-only";
const pickTargets = (all, onlyUntagged) => (onlyUntagged ? all.filter((q) => isUntaggedTopic(q.topic)) : all);

/** Matched rows, with any manual edits from a saved draft laid over them. */
function buildRows(reply, subjects, targets, keyOf, rowState = {}) {
  return matchTags(parseTagReply(reply), subjects, targets, keyOf).map((row) => {
    const base = { ...row, apply: defaultApply(row) };
    const saved = rowState[row.question.id];
    return saved ? { ...base, subject: saved[0], topic: saved[1], apply: Boolean(saved[2]), edited: Boolean(saved[3]) } : base;
  });
}

/** Tag a paper's questions with subjects and topics from a saved syllabus, using any AI chat tool. */
export default function TagTopicsDialog({ paper, onClose }) {
  const library = useLibrary();
  const toast = useToast();

  const allQuestions = useMemo(() => sortByNumber(library.questionsByPaper.get(paper.id) || []), [library.questionsByPaper, paper.id]);

  // An unfinished session for this paper (reply pasted, review half done) is picked up where it stopped.
  const [restored] = useState(() => loadTagDraft(paper.id));
  const [step, setStep] = useState(restored ? (restored.step === 2 ? 2 : 1) : 0);

  /* ---- step 1: syllabus ---- */
  const [syllabi, setSyllabi] = useState(loadSyllabi);
  const [selectedId, setSelectedId] = useState(() => {
    const last = restored?.syllabus?.id || loadLastSyllabusId();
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
  const [chunkSize, setChunkSize] = useState(restored?.chunkSize || 40);
  const [onlyUntagged, setOnlyUntagged] = useState(Boolean(restored?.onlyUntagged));
  const [copied, setCopied] = useState(() => new Set());
  const [manual, setManual] = useState(null);
  const [reply, setReply] = useState(restored?.reply || "");
  const [active, setActive] = useState(restored?.syllabus || null); // the syllabus the prompts were built from

  const targets = useMemo(() => pickTargets(allQuestions, onlyUntagged), [allQuestions, onlyUntagged]);
  const chunks = useMemo(() => chunkQuestions(targets, chunkSize), [targets, chunkSize]);
  const { keyOf, repeated: repeatedNumbers } = useMemo(() => makeKeyOf(targets), [targets]);
  const activeSubjects = useMemo(() => (active ? parseSyllabus(active.text).subjects : []), [active]);

  const promptFor = (index) =>
    buildTagPrompt({
      syllabusName: active.name,
      subjects: activeSubjects,
      questions: chunks[index],
      part: index + 1,
      parts: chunks.length,
      keyOf,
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
  const [rows, setRows] = useState(() => {
    if (restored?.step !== 2) return [];
    const picked = pickTargets(allQuestions, Boolean(restored.onlyUntagged));
    return buildRows(restored.reply, parseSyllabus(restored.syllabus.text).subjects, picked, makeKeyOf(picked).keyOf, restored.rowState);
  });
  const [updateSubject, setUpdateSubject] = useState(restored ? restored.updateSubject !== false : true);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [busy, setBusy] = useState(false);
  const [focusId, setFocusId] = useState(() => (rows.find((r) => r.status !== "ok") || rows[0])?.question.id ?? null);
  const [lang, setLang] = useState("en");

  const goReview = () => {
    const matched = buildRows(reply, activeSubjects, targets, keyOf);
    if (matched.every((r) => r.status === "missing")) {
      toast.error("No tags found in that reply. Paste the JSON the AI returned.");
      return;
    }
    setRows(matched);
    setFocusId((matched.find((r) => r.status !== "ok") || matched[0]).question.id);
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
  const focusIndex = Math.max(0, shownRows.findIndex((r) => r.question.id === focusId));
  const current = shownRows.find((r) => r.question.id === focusId) || shownRows[0] || null;
  const go = (delta) => {
    const next = shownRows[focusIndex + delta];
    if (next) setFocusId(next.question.id);
  };
  const goNextToReview = () => {
    const ordered = [...shownRows.slice(focusIndex + 1), ...shownRows.slice(0, focusIndex)];
    const next = ordered.find((r) => r.status !== "ok" && !r.edited);
    if (next) setFocusId(next.question.id);
    else toast.info("Nothing else needs a look.");
  };
  const subjectMismatch =
    !updateSubject && rows.some((r) => r.subject && r.apply && !updateForRow(r, { updateSubject }) && r.topic);

  const apply = async () => {
    if (!updates.length) return;
    setBusy(true);
    try {
      const n = await library.tagQuestions(updates);
      finished.current = true;
      clearTagDraft(paper.id);
      toast.success(`Tagged ${pluralize(n, "question")}.`);
      onClose();
    } catch (error) {
      toast.error(error.message || "Could not save the tags.");
      setBusy(false);
    }
  };

  /* ---- keeping the work safe ---- */
  const finished = useRef(false);
  const draftSaved = useRef(true);

  useEffect(() => {
    if (!active) return undefined;
    if (!reply.trim()) {
      clearTagDraft(paper.id);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      if (finished.current) return;
      const rowState = {};
      rows.forEach((r) => {
        if (r.edited || r.apply !== defaultApply(r)) rowState[r.question.id] = [r.subject, r.topic, r.apply ? 1 : 0, r.edited ? 1 : 0];
      });
      draftSaved.current = saveTagDraft(paper.id, {
        syllabus: active,
        reply,
        chunkSize,
        onlyUntagged,
        step: step === 2 ? 2 : 1,
        updateSubject,
        rowState,
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [active, reply, rows, step, chunkSize, onlyUntagged, updateSubject, paper.id]);

  const hasReply = Boolean(reply.trim());
  const unsavedSyllabus = step === 0 && dirty && Boolean(name.trim() || text.trim());
  const confirmClose = useUnsavedGuard(!busy && (hasReply || unsavedSyllabus), {
    title: hasReply ? "Close tagging for now?" : "Discard this syllabus?",
    message: () =>
      hasReply
        ? draftSaved.current
          ? "Your pasted AI reply and review are kept on this device. Open Tag topics on this paper again to carry on where you stopped."
          : "Your pasted AI reply and review could not be saved on this device, so closing now will lose them."
        : "This syllabus hasn't been saved yet. Close without saving it?",
    confirmLabel: hasReply ? "Close for now" : "Discard",
    cancelLabel: "Keep working",
    tone: hasReply ? "primary" : "danger",
  });
  const requestClose = async () => {
    if (await confirmClose()) onClose();
  };

  useEffect(() => {
    if (restored) toast.info("Picked up your unfinished tagging for this paper.");
  }, [restored, toast]);

  /* ---- render ---- */
  const footer =
    step === 0 ? (
      <>
        <button type="button" className="btn" onClick={requestClose}>Cancel</button>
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
      onClose={requestClose}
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
          {hasReply && (
            <div className="form-actions" style={{ justifyContent: "flex-start" }}>
              <button type="button" className="btn btn-quiet" onClick={() => setReply("")}>Clear reply and start over</button>
              <span className="muted small">Your reply is saved on this device while you work.</span>
            </div>
          )}
          {repeatedNumbers && (
            <div className="callout callout-warn">
              <AlertTriangle size={16} /> Some questions in this paper share a number, so the prompts number them by their place in the list (1, 2, 3…).
            </div>
          )}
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
            <details className="callout callout-warn tag-sections">
              <summary>
                <AlertTriangle size={16} /> Exam sections follow the subject: {sections.before.length} now, {sections.after.length} after this.
                Past attempts keep their old sections. <u>Details</u>
              </summary>
              <p><strong>Now:</strong> {sections.before.map(([n, c]) => `${n} (${c})`).join(", ")}</p>
              <p><strong>After:</strong> {sections.after.map(([n, c]) => `${n} (${c})`).join(", ")}</p>
            </details>
          )}
          {subjectMismatch && (
            <div className="callout callout-warn">
              <AlertTriangle size={16} />
              <span>Some answers were skipped because their subject differs from the paper’s current subject. Tick “Also set each question’s subject” to use them.</span>
            </div>
          )}

          {!current ? (
            <p className="muted">No questions to show.</p>
          ) : (
            <div className="tag-review">
              <ul className="tag-list" aria-label="Questions">
                {shownRows.map((r) => {
                  const [label, tone] = r.edited ? ["Edited", "ok"] : STATUS_LABEL[r.status];
                  return (
                    <li key={r.question.id} className={`tag-item ${r.question.id === current.question.id ? "is-focus" : ""}`}>
                      <input
                        type="checkbox"
                        aria-label={`Apply to question ${r.question.questionNumber}`}
                        checked={r.apply}
                        disabled={!r.subject}
                        onChange={(e) => patchRow(r.question.id, { apply: e.target.checked })}
                      />
                      <button type="button" className="tag-item-main" onClick={() => setFocusId(r.question.id)}>
                        <span className="tag-item-num">{r.question.questionNumber}</span>
                        <span className="tag-item-body">
                          <span className="tag-q">{questionSnippet(r.question, 70)}</span>
                          <span className="muted small">
                            {r.subject ? `${r.subject}${r.topic ? ` › ${r.topic}` : ""}` : "No tag yet"}
                          </span>
                        </span>
                        <Chip tone={tone}>{label}</Chip>
                      </button>
                    </li>
                  );
                })}
              </ul>

              <section className="tag-detail" aria-label={`Question ${current.question.questionNumber}`}>
                <div className="tag-detail-head">
                  <strong>Question {current.question.questionNumber}</strong>
                  <span className="muted small">
                    {focusIndex + 1} of {shownRows.length} · now: {current.question.subject || "—"}
                    {current.question.topic ? ` › ${current.question.topic}` : ""}
                  </span>
                  <span className="tag-nav">
                    <button type="button" className="btn btn-quiet" aria-label="Previous question" disabled={focusIndex === 0} onClick={() => go(-1)}>
                      <ChevronLeft size={16} />
                    </button>
                    <button type="button" className="btn btn-quiet" aria-label="Next question" disabled={focusIndex >= shownRows.length - 1} onClick={() => go(1)}>
                      <ChevronRight size={16} />
                    </button>
                    <button type="button" className="btn btn-quiet" disabled={!attention} onClick={goNextToReview}>Next to review</button>
                  </span>
                </div>

                <div className="tag-detail-pick">
                  <Field label="Subject">
                    {(id) => (
                      <select id={id} value={current.subject} onChange={(e) => editSubject(current, e.target.value)}>
                        <option value="">— none —</option>
                        {activeSubjects.map((sub) => <option key={sub.name} value={sub.name}>{sub.name}</option>)}
                      </select>
                    )}
                  </Field>
                  <Field label="Topic">
                    {(id) => (
                      <select
                        id={id}
                        value={current.topic}
                        disabled={!current.subject}
                        onChange={(e) => patchRow(current.question.id, { topic: e.target.value, apply: Boolean(current.subject), edited: true })}
                      >
                        <option value="">— none —</option>
                        {(activeSubjects.find((sub) => sub.name === current.subject)?.topics || []).map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                    )}
                  </Field>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={current.apply}
                      disabled={!current.subject}
                      onChange={(e) => patchRow(current.question.id, { apply: e.target.checked })}
                    />
                    <span>Apply</span>
                  </label>
                  {!current.edited && (current.aiSubject || current.aiTopic) && current.status !== "ok" && (
                    <small className="muted tag-ai">AI said: {[current.aiSubject, current.aiTopic].filter(Boolean).join(" › ")}</small>
                  )}
                </div>
                <div className="tag-detail-body">
                  {hasTranslation(current.question) && (
                    <div className="lang-switch">
                      <Segmented
                        label="Question language"
                        value={lang}
                        onChange={setLang}
                        options={[
                          { value: "en", label: LANGUAGES.en.native },
                          { value: "gu", label: LANGUAGES.gu.native },
                        ]}
                      />
                    </div>
                  )}
                  <QuestionView
                    key={current.question.id}
                    question={localizeQuestion(current.question, hasTranslation(current.question) ? lang : "en")}
                    reveal={false}
                    showExplanation={false}
                  />
                </div>

              </section>
            </div>
          )}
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
