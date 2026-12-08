import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { useLibrary } from "../../state/LibraryContext.jsx";
import { replaceQuery } from "../../state/router.js";
import { useConfirm, useToast } from "../../ui/Feedback.jsx";
import { EmptyState, SearchInput } from "../../ui/Primitives.jsx";
import { BookOpen, Pencil, Plus, Star, Trash2 } from "../../ui/icons.js";
import QuestionEditor from "./QuestionEditor.jsx";
import QuestionViewer, { QuestionStatusChips } from "./QuestionViewer.jsx";
import { isQuestionReady, paperTitle, questionPreview } from "../../lib/schema.js";

const PAGE = 40;

/** [[name, count], …] of the non-empty values, sorted by name. */
function countBy(list, pick) {
  const counts = new Map();
  for (const item of list) {
    const key = pick(item);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts].sort((a, b) => a[0].localeCompare(b[0]));
}

const STATUS_OPTIONS = [
  { value: "all", label: "All questions" },
  { value: "ready", label: "Ready for exams" },
  { value: "review", label: "Needs review" },
  { value: "starred", label: "Starred" },
  { value: "unattempted", label: "Never attempted" },
  { value: "wrong", label: "Last attempt wrong" },
];

const STATUS_TEST = {
  all: () => true,
  ready: (q) => isQuestionReady(q),
  review: (q) => !isQuestionReady(q),
  starred: (q) => q.starred,
  unattempted: (q, stat) => !stat,
  wrong: (q, stat) => stat?.last === "wrong",
};

/**
 * The question bank. Rendered either across all papers (the Questions page) or locked to one
 * paper (the paper page) — one component, one set of filters, one editor, one viewer.
 */
export default function QuestionBrowser({ paperId = null, initialStatus = "all", autoAdd = false }) {
  const library = useLibrary();
  const toast = useToast();
  const confirm = useConfirm();

  const [search, setSearch] = useState("");
  const [paperFilter, setPaperFilter] = useState("");
  const [subject, setSubject] = useState("");
  const [topic, setTopic] = useState("");
  const [status, setStatus] = useState(initialStatus);
  const [visible, setVisible] = useState(PAGE);
  const [viewing, setViewing] = useState(null); // index into `filtered`
  const [editor, setEditor] = useState(() => (autoAdd ? { question: null } : null)); // { question } | { question: null }

  useEffect(() => {
    if (autoAdd) replaceQuery({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const deferredSearch = useDeferredValue(search);
  // Changing any filter shows the first page again.
  const filter = (setter) => (value) => {
    setter(value);
    setVisible(PAGE);
  };
  const scope = paperId || paperFilter;
  const base = useMemo(
    () => (paperId ? library.questionsByPaper.get(paperId) || [] : library.questions),
    [paperId, library.questionsByPaper, library.questions],
  );
  const paperTitles = useMemo(
    () => new Map(library.papers.map((p) => [p.id, paperTitle(p)])),
    [library.papers],
  );

  const haystacks = useMemo(() => {
    const map = new Map();
    for (const q of base) {
      map.set(
        q.id,
        [q.question, q.comprehension, ...(q.options || []), q.translations?.gu?.question, ...(q.translations?.gu?.options || []), q.notes, q.subject, q.topic, String(q.questionNumber)]
          .join(" ")
          .toLowerCase(),
      );
    }
    return map;
  }, [base]);

  // Filters form a chain: paper → subject → topic. Each list only offers what exists in the selection above it, and a
  // selection that disappears (e.g. its last question was deleted) quietly falls back to "all".
  const inPaper = useMemo(() => (scope ? base.filter((q) => q.paperId === scope) : base), [base, scope]);
  const subjectOptions = useMemo(() => countBy(inPaper, (q) => q.subject), [inPaper]);
  const effSubject = subjectOptions.some(([name]) => name === subject) ? subject : "";
  const topicOptions = useMemo(
    () => countBy(effSubject ? inPaper.filter((q) => q.subject === effSubject) : [], (q) => q.topic),
    [inPaper, effSubject],
  );
  const effTopic = topicOptions.some(([name]) => name === topic) ? topic : "";

  const filtered = useMemo(() => {
    const needle = deferredSearch.trim().toLowerCase();
    const test = STATUS_TEST[status] || STATUS_TEST.all;
    return base
      .filter((q) => {
        if (!paperId && scope && q.paperId !== scope) return false;
        if (effSubject && q.subject !== effSubject) return false;
        if (effTopic && q.topic !== effTopic) return false;
        if (!test(q, library.questionStats.get(q.id))) return false;
        return !needle || haystacks.get(q.id).includes(needle);
      })
      .sort((a, b) =>
        a.paperId === b.paperId ? a.questionNumber - b.questionNumber : a.paperId.localeCompare(b.paperId),
      );
  }, [base, deferredSearch, effSubject, effTopic, status, scope, paperId, haystacks, library.questionStats]);


  const remove = async (question) => {
    const ok = await confirm({
      title: `Delete question ${question.questionNumber}?`,
      message: "Images used only by this question are removed too. Past exam results keep their recorded score.",
      confirmLabel: "Delete question",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await library.deleteQuestion(question.id);
      setViewing(null);
      toast.success(`Question ${question.questionNumber} deleted.`);
    } catch (error) {
      toast.error(error.message || "Could not delete the question.");
    }
  };

  const star = async (question) => {
    try {
      await library.toggleStar(question);
    } catch (error) {
      toast.error(error.message || "Could not update the star.");
    }
  };

  const filtersActive = Boolean(search || effSubject || effTopic || status !== "all" || (!paperId && paperFilter));
  const resetFilters = () => {
    setSearch("");
    setSubject("");
    setTopic("");
    setStatus("all");
    setPaperFilter("");
    setVisible(PAGE);
  };

  return (
    <div className="browser">
      <div className="toolbar">
        <SearchInput value={search} onChange={filter(setSearch)} placeholder="Search questions, options, notes" />
        {!paperId && (
          <select
          aria-label="Paper"
          value={paperFilter}
          onChange={(e) => {
            filter(setPaperFilter)(e.target.value);
            setSubject("");                                   // subjects belong to the chosen paper
            setTopic("");
          }}
        >
            <option value="">All papers</option>
            {library.paperList.map((p) => <option key={p.id} value={p.id}>{p.displayTitle}</option>)}
          </select>
        )}
        <select aria-label="Subject" value={effSubject} onChange={(e) => { filter(setSubject)(e.target.value); setTopic(""); }}>
          <option value="">All subjects</option>
          {subjectOptions.map(([name, n]) => <option key={name} value={name}>{name} ({n})</option>)}
        </select>
        <select
          aria-label="Topic"
          value={effTopic}
          onChange={(e) => filter(setTopic)(e.target.value)}
          disabled={!effSubject || !topicOptions.length}
          title={!effSubject ? "Choose a subject to filter by topic" : undefined}
        >
          <option value="">{effSubject ? "All topics" : "Topics (pick a subject)"}</option>
          {topicOptions.map(([name, n]) => <option key={name} value={name}>{name} ({n})</option>)}
        </select>
        <select aria-label="Status" value={status} onChange={(e) => filter(setStatus)(e.target.value)}>
          {STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {paperId && (
          <button type="button" className="btn btn-primary" onClick={() => setEditor({ question: null })}>
            <Plus size={16} /> Add question
          </button>
        )}
      </div>

      <p className="result-count" aria-live="polite">
        {filtered.length === base.length ? `${base.length} question${base.length === 1 ? "" : "s"}` : `${filtered.length} of ${base.length} questions`}
        {filtersActive && <button type="button" className="link-btn" onClick={resetFilters}>Clear filters</button>}
      </p>

      {filtered.length === 0 ? (
        base.length === 0 ? (
          <EmptyState icon={BookOpen} title="No questions yet"
            action={paperId ? <button className="btn btn-primary" onClick={() => setEditor({ question: null })}><Plus size={16} /> Add the first question</button> : null}>
            {paperId ? "Add questions one by one, or import a response sheet as a new paper." : "Import or create a paper to see its questions here."}
          </EmptyState>
        ) : (
          <EmptyState icon={BookOpen} title="No questions match"
            action={<button className="btn" onClick={resetFilters}>Clear filters</button>}>
            Try a different search or remove a filter.
          </EmptyState>
        )
      ) : (
        <ul className="q-list">
          {filtered.slice(0, visible).map((q, i) => {
            const stat = library.questionStats.get(q.id);
            return (
              <li key={q.id} className={`q-row ${isQuestionReady(q) ? "" : "is-flagged"}`}>
                <button type="button" className="q-row-main" onClick={() => setViewing(i)}>
                  <span className="q-num">{q.questionNumber}</span>
                  <span className="q-row-text">
                    <span className="q-preview">{questionPreview(q, 200)}</span>
                    <span className="q-meta">
                      {!paperId && <span>{paperTitles.get(q.paperId) || q.paperId}</span>}
                      {q.subject && <span>{q.subject}{q.topic ? ` › ${q.topic}` : ""}</span>}
                      <QuestionStatusChips question={q} stat={stat} />
                    </span>
                  </span>
                </button>
                <div className="q-row-actions">
                  <button type="button" className={`icon-btn ${q.starred ? "is-on" : ""}`} aria-pressed={q.starred}
                    aria-label={q.starred ? "Remove star" : "Star question"} title="Star" onClick={() => star(q)}>
                    <Star size={16} />
                  </button>
                  <button type="button" className="icon-btn" aria-label={`Edit question ${q.questionNumber}`} title="Edit" onClick={() => setEditor({ question: q })}>
                    <Pencil size={16} />
                  </button>
                  <button type="button" className="icon-btn" aria-label={`Delete question ${q.questionNumber}`} title="Delete" onClick={() => remove(q)}>
                    <Trash2 size={16} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {filtered.length > visible && (
        <div className="load-more">
          <button type="button" className="btn" onClick={() => setVisible((v) => v + PAGE)}>
            Show more ({filtered.length - visible} remaining)
          </button>
        </div>
      )}

      {viewing !== null && filtered[viewing] && !editor && (
        <QuestionViewer
          list={filtered}
          index={viewing}
          paperTitles={paperTitles}
          stats={library.questionStats}
          onIndex={setViewing}
          onClose={() => setViewing(null)}
          onEdit={(q) => setEditor({ question: q })}
          onDelete={remove}
          onStar={star}
        />
      )}

      {editor && (
        <QuestionEditor
          // Re-mount when switching between questions so the form never shows stale content.
          key={editor.question?.id || "new"}
          paperId={editor.question?.paperId || paperId}
          question={editor.question}
          defaults={{ subject: effSubject, topic: effTopic }}
          onClose={() => setEditor(null)}
        />
      )}
    </div>
  );
}
