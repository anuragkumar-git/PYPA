import { useMemo, useState } from "react";
import { useLibrary } from "../state/LibraryContext.jsx";
import { hrefTo } from "../state/router.js";
import { useConfirm, useToast } from "../ui/Feedback.jsx";
import Modal from "../ui/Modal.jsx";
import { EmptyState, Field } from "../ui/Primitives.jsx";
import { Pencil, Plus, Tags, Trash2 } from "../ui/icons.js";
import { pluralize } from "../lib/format.js";

/** Create / rename / delete subjects and topics. Renames and deletes update every question. */
function NameDialog({ title, label, initial = "", submitLabel, onSubmit, onClose }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event) => {
    event.preventDefault();
    if (!value.trim()) return setError("Enter a name.");
    setBusy(true);
    try {
      await onSubmit(value.trim());
      onClose();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <Modal size="sm" title={title} onClose={onClose}>
      <form className="form-stack" onSubmit={submit} noValidate>
        <Field label={label} error={error} required>
          {(id) => <input id={id} value={value} maxLength={80} data-autofocus onChange={(e) => setValue(e.target.value)} />}
        </Field>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{submitLabel}</button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteSubjectDialog({ subject, count, others, onConfirm, onClose }) {
  const [moveTo, setMoveTo] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      size="sm"
      title={`Delete subject “${subject.name}”?`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await onConfirm(moveTo);
              onClose();
            }}
          >
            Delete subject
          </button>
        </>
      }
    >
      <p className="confirm-message">
        {count ? `${pluralize(count, "question")} use this subject.` : "No questions use this subject."} Its topics are
        {moveTo ? " moved with them." : " removed."}
      </p>
      {count > 0 && (
        <Field label="What should happen to those questions?">
          {(id) => (
            <select id={id} value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
              <option value="">Leave them unclassified</option>
              {others.map((s) => <option key={s} value={s}>Move to {s}</option>)}
            </select>
          )}
        </Field>
      )}
    </Modal>
  );
}

export default function TopicsPage() {
  const library = useLibrary();
  const toast = useToast();
  const confirm = useConfirm();
  const [selected, setSelected] = useState("");
  const [dialog, setDialog] = useState(null);

  const subjectRecords = useMemo(
    () => library.categories.filter((c) => c.type === "subject").sort((a, b) => a.name.localeCompare(b.name)),
    [library.categories],
  );
  const counts = useMemo(() => {
    const subjectCount = new Map();
    const topicCount = new Map();
    let unclassified = 0;
    for (const q of library.questions) {
      if (!q.subject) unclassified++;
      else subjectCount.set(q.subject, (subjectCount.get(q.subject) || 0) + 1);
      if (q.subject && q.topic) {
        const key = `${q.subject}::${q.topic}`;
        topicCount.set(key, (topicCount.get(key) || 0) + 1);
      }
    }
    return { subjectCount, topicCount, unclassified };
  }, [library.questions]);

  const active = subjectRecords.find((s) => s.name === selected) || subjectRecords[0] || null;
  const topicRecords = active
    ? library.categories
        .filter((c) => c.type === "topic" && c.parentId === active.name)
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];

  const run = async (task, success) => {
    try {
      const result = await task();
      if (success) toast.success(typeof success === "function" ? success(result) : success);
    } catch (error) {
      toast.error(error.message || "That didn’t work.");
      throw error;
    }
  };

  const renameSubject = (record) =>
    setDialog({
      title: "Rename subject",
      label: "Subject name",
      initial: record.name,
      submitLabel: "Rename",
      onSubmit: (name) =>
        run(() => library.renameCategory(record.id, name), (r) => {
          if (r.merged) setSelected(name);
          else setSelected(name);
          return r.merged
            ? `Merged into the existing “${name}”. ${pluralize(r.affected, "question")} updated.`
            : `Renamed. ${pluralize(r.affected, "question")} updated.`;
        }),
    });

  const renameTopic = (record) =>
    setDialog({
      title: "Rename topic",
      label: "Topic name",
      initial: record.name,
      submitLabel: "Rename",
      onSubmit: (name) =>
        run(() => library.renameCategory(record.id, name), (r) =>
          r.merged ? `Merged with the existing topic. ${pluralize(r.affected, "question")} updated.` : `Renamed. ${pluralize(r.affected, "question")} updated.`),
    });

  const removeTopic = async (record) => {
    const count = counts.topicCount.get(`${record.parentId}::${record.name}`) || 0;
    const ok = await confirm({
      title: `Delete topic “${record.name}”?`,
      message: count
        ? `${pluralize(count, "question")} will keep their subject and simply lose this topic.`
        : "No questions use this topic.",
      confirmLabel: "Delete topic",
      tone: "danger",
    });
    if (ok) await run(() => library.deleteCategory(record.id), "Topic deleted.").catch(() => {});
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Subjects &amp; topics</h1>
          <p className="muted">Organise questions. Renaming or deleting here updates every question that uses the name.</p>
        </div>
        <button type="button" className="btn btn-primary"
          onClick={() => setDialog({
            title: "New subject", label: "Subject name", submitLabel: "Add subject",
            onSubmit: (name) => run(() => library.addCategory("subject", name), "Subject added.").then(() => setSelected(name)),
          })}>
          <Plus size={16} /> New subject
        </button>
      </header>

      {subjectRecords.length === 0 ? (
        <EmptyState icon={Tags} title="No subjects yet">
          Subjects appear when you import a paper, or add one here to start organising.
        </EmptyState>
      ) : (
        <div className="split">
          <section className="panel" aria-label="Subjects">
            <h3>Subjects</h3>
            <ul className="manage-list">
              {subjectRecords.map((s) => (
                <li key={s.id} className={active?.id === s.id ? "is-active" : ""}>
                  <button type="button" className="manage-main" onClick={() => setSelected(s.name)} aria-current={active?.id === s.id}>
                    <strong>{s.name}</strong>
                    <span className="muted small">{pluralize(counts.subjectCount.get(s.name) || 0, "question")}</span>
                  </button>
                  <button type="button" className="icon-btn" aria-label={`Rename ${s.name}`} onClick={() => renameSubject(s)}><Pencil size={15} /></button>
                  <button type="button" className="icon-btn" aria-label={`Delete ${s.name}`}
                    onClick={() => setDialog({ deleteSubject: s })}><Trash2 size={15} /></button>
                </li>
              ))}
            </ul>
            {counts.unclassified > 0 && (
              <p className="muted small">
                {pluralize(counts.unclassified, "question")} have no subject. <a href={hrefTo("questions")}>Browse questions</a> and edit them to assign one.
              </p>
            )}
          </section>

          <section className="panel" aria-label="Topics">
            <div className="panel-head">
              <h3>{active ? `Topics in ${active.name}` : "Topics"}</h3>
              {active && (
                <button type="button" className="btn"
                  onClick={() => setDialog({
                    title: `New topic in ${active.name}`, label: "Topic name", submitLabel: "Add topic",
                    onSubmit: (name) => run(() => library.addCategory("topic", name, active.name), "Topic added."),
                  })}>
                  <Plus size={15} /> New topic
                </button>
              )}
            </div>
            {topicRecords.length === 0 ? (
              <p className="muted">No topics under this subject yet.</p>
            ) : (
              <ul className="manage-list">
                {topicRecords.map((t) => (
                  <li key={t.id}>
                    <div className="manage-main static">
                      <strong>{t.name}</strong>
                      <span className="muted small">{pluralize(counts.topicCount.get(`${t.parentId}::${t.name}`) || 0, "question")}</span>
                    </div>
                    <button type="button" className="icon-btn" aria-label={`Rename ${t.name}`} onClick={() => renameTopic(t)}><Pencil size={15} /></button>
                    <button type="button" className="icon-btn" aria-label={`Delete ${t.name}`} onClick={() => removeTopic(t)}><Trash2 size={15} /></button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {dialog?.deleteSubject && (
        <DeleteSubjectDialog
          subject={dialog.deleteSubject}
          count={counts.subjectCount.get(dialog.deleteSubject.name) || 0}
          others={subjectRecords.filter((s) => s.id !== dialog.deleteSubject.id).map((s) => s.name)}
          onClose={() => setDialog(null)}
          onConfirm={(moveTo) =>
            run(() => library.deleteCategory(dialog.deleteSubject.id, { moveTo }), "Subject deleted.").catch(() => {})
          }
        />
      )}
      {dialog && !dialog.deleteSubject && <NameDialog {...dialog} onClose={() => setDialog(null)} />}
    </div>
  );
}
