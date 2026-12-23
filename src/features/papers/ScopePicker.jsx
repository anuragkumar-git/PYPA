import { topicKey } from "../../lib/questionScope.js";

const toggled = (set, keys, on) => {
  const next = new Set(set);
  keys.forEach((k) => (on ? next.add(k) : next.delete(k)));
  return next;
};

export function Check({ label, checked, partial = false, onChange }) {
  return (
    <label className="check-row">
      <input type="checkbox" checked={checked} ref={(el) => el && (el.indeterminate = partial)} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

const list = { display: "grid", gap: 8, maxHeight: "34vh", overflowY: "auto", margin: "8px 0 16px" };
const inner = { display: "grid", gap: 8, margin: "6px 0 0 26px" };

export default function ScopePicker({ papers, questions, paperIds, setPaperIds, picked, setPicked }) {
  const chosen = papers.filter((p) => paperIds.has(p.id)).length;
  const subjects = new Map(); // subject -> Map(key -> { topic, count })
  for (const q of questions) {
    if (!paperIds.has(q.paperId)) continue;
    const topics = subjects.get(q.subject || "") || new Map();
    const key = topicKey(q);
    topics.set(key, { topic: q.topic || "", count: (topics.get(key)?.count || 0) + 1 });
    subjects.set(q.subject || "", topics);
  }
  const hidden = [...picked].filter((k) => ![...subjects.values()].some((t) => t.has(k))).length;

  return (
    <div>
      <details>
        <summary><strong>Papers</strong> ({chosen} of {papers.length})</summary>
        <div style={list}>
          <Check label="All papers" checked={chosen === papers.length} partial={chosen > 0 && chosen < papers.length}
            onChange={(on) => setPaperIds(new Set(on ? papers.map((p) => p.id) : []))} />
          {papers.map((p) => (
            <Check key={p.id} label={[p.title || p.displayTitle || p.id, p.shift].filter(Boolean).join(" · ")} checked={paperIds.has(p.id)}
              onChange={(on) => setPaperIds(toggled(paperIds, [p.id], on))} />
          ))}
        </div>
      </details>

      <p>
        <strong>Subjects &amp; topics</strong> <span className="muted small">{picked.size ? "" : "(none ticked = all)"}</span>{" "}
        {picked.size > 0 && <button type="button" className="link-btn" onClick={() => setPicked(new Set())}>Clear</button>}
      </p>
      <div style={list}>
        {[...subjects].sort(([a], [b]) => a.localeCompare(b)).map(([subject, topics]) => {
          const keys = [...topics.keys()];
          const on = keys.filter((k) => picked.has(k)).length;
          const total = [...topics.values()].reduce((sum, t) => sum + t.count, 0);
          return (
            <div key={subject}>
              <Check label={<strong>{subject || "No subject"} ({total})</strong>} checked={on === keys.length} partial={on > 0 && on < keys.length}
                onChange={(v) => setPicked(toggled(picked, keys, v))} />
              <details>
                <summary className="muted small" style={{ marginLeft: 26 }}>Topics ({keys.length})</summary>
                <div style={inner}>
                  {[...topics].sort(([, a], [, b]) => a.topic.localeCompare(b.topic)).map(([key, t]) => (
                    <Check key={key} label={`${t.topic || "No topic"} (${t.count})`} checked={picked.has(key)}
                      onChange={(v) => setPicked(toggled(picked, [key], v))} />
                  ))}
                </div>
              </details>
            </div>
          );
        })}
        {!subjects.size && <p className="muted small">Select a paper with questions.</p>}
      </div>
      {hidden > 0 && <p className="muted small">{hidden} ticked topic(s) are not in the selected papers.</p>}
    </div>
  );
}
