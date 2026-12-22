import { useEffect, useState } from "react";
import { Field } from "../../ui/Primitives.jsx";

/** Title / date / shift — the metadata every paper has, however it was created. */
export default function PaperDetailsForm({ initial = {}, submitLabel = "Save", busy = false, onSubmit, onCancel, onDirtyChange, autoFocus = true }) {
  const [title, setTitle] = useState(initial.title || "");
  const [date, setDate] = useState(initial.date || "");
  const [shift, setShift] = useState(initial.shift || "");
  const [error, setError] = useState("");

  const changed =
    title.trim() !== (initial.title || "").trim() || date !== (initial.date || "") || shift.trim() !== (initial.shift || "").trim();
  useEffect(() => {
    onDirtyChange?.(changed);
  }, [changed, onDirtyChange]);

  const submit = (event) => {
    event.preventDefault();
    if (!title.trim()) {
      setError("Give the paper a title.");
      return;
    }
    setError("");
    onSubmit({ title: title.trim(), date, shift: shift.trim() });
  };

  return (
    <form className="form-stack" onSubmit={submit} noValidate>
      <Field label="Title" error={error} required>
        {(id) => (
          <input
            id={id}
            value={title}
            maxLength={140}
            autoFocus={autoFocus}
            data-autofocus
            placeholder="e.g. RRB JE CBT 1 · 12 Jun 2024 · Shift 2"
            onChange={(event) => setTitle(event.target.value)}
          />
        )}
      </Field>
      <div className="form-row">
        <Field label="Exam date">
          {(id) => <input id={id} type="date" value={date} onChange={(event) => setDate(event.target.value)} />}
        </Field>
        <Field label="Shift / time">
          {(id) => (
            <input id={id} value={shift} maxLength={60} placeholder="e.g. 9:00 AM – 10:30 AM"
              onChange={(event) => setShift(event.target.value)} />
          )}
        </Field>
      </div>
      <div className="form-actions">
        {onCancel && <button type="button" className="btn" onClick={onCancel} disabled={busy}>Cancel</button>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : submitLabel}</button>
      </div>
    </form>
  );
}
