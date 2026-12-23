import { useCallback, useEffect, useMemo, useState } from "react";
import { getExamAnalyticsData } from "../db.js";
import { useLibrary } from "../state/LibraryContext.jsx";
import { hrefTo } from "../state/router.js";
import { useConfirm, useToast } from "../ui/Feedback.jsx";
import { EmptyState, Progress, Spinner, Stat } from "../ui/Primitives.jsx";
import { AlertTriangle, BarChart3, RefreshCw, Trash2 } from "../ui/icons.js";
import { average, formatDateTime, formatDuration, formatMarks, percent } from "../lib/format.js";
import { paperTitle } from "../lib/schema.js";

/** Score-over-time line, drawn as inline SVG (no chart dependency). */
function TrendChart({ points }) {
  if (points.length < 2) return <p className="muted small">Complete two or more exams to see your score trend.</p>;
  const W = 640, H = 160, P = 24;
  const x = (i) => P + (i * (W - P * 2)) / (points.length - 1);
  const y = (v) => H - P - (v / 100) * (H - P * 2);
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.pct).toFixed(1)}`).join(" ");
  return (
    <svg className="trend" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Score trend over ${points.length} exams, latest ${points.at(-1).pct}%`}>
      {[0, 50, 100].map((g) => (
        <g key={g}>
          <line x1={P} x2={W - P} y1={y(g)} y2={y(g)} className="trend-grid" />
          <text x={4} y={y(g) + 4} className="trend-label">{g}%</text>
        </g>
      ))}
      <path d={path} className="trend-line" />
      {points.map((p, i) => (
        <circle key={p.id} cx={x(i)} cy={y(p.pct)} r="4" className="trend-dot"><title>{`${p.pct}% · ${formatDateTime(p.at)}`}</title></circle>
      ))}
    </svg>
  );
}

function Bars({ rows, emptyText }) {
  if (!rows.length) return <p className="muted small">{emptyText}</p>;
  return (
    <ul className="bars">
      {rows.map((row) => (
        <li key={row.name}>
          <div className="bars-meta">
            <strong>{row.name}</strong>
            <span className="muted small">{row.correct}/{row.attempted} correct · {formatDuration(row.avgTime)} avg</span>
          </div>
          <div className="bars-score">
            <span>{row.accuracy}%</span>
            <Progress value={row.accuracy} tone={row.accuracy >= 70 ? "ok" : row.accuracy >= 40 ? "warn" : "bad"} label={`${row.name} accuracy`} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function groupRows(attempts, keyOf) {
  const groups = new Map();
  attempts.forEach((attempt) =>
    attempt.responses.forEach((r) => {
      const name = keyOf(r);
      const row = groups.get(name) || { name, attempted: 0, correct: 0, time: 0, count: 0 };
      row.count++;
      row.time += Number(r.timeSpentMs) || 0;
      if (r.isAttempted) {
        row.attempted++;
        if (r.correct) row.correct++;
      }
      groups.set(name, row);
    }),
  );
  return [...groups.values()].map((row) => ({
    ...row,
    accuracy: percent(row.correct, row.attempted),
    avgTime: row.count ? row.time / row.count : 0,
  }));
}

/**
 * Exam analytics. Standalone page, or embedded in a paper (paperId set).
 * Correctness is re-evaluated against the live answer key where the question still exists.
 */
export default function AnalyticsPage({ paperId = null, embedded = false, onRevisit }) {
  const library = useLibrary();
  const toast = useToast();
  const confirm = useConfirm();
  const [data, setData] = useState({ attempts: [], responses: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [paperFilter, setPaperFilter] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const scope = paperId || paperFilter;
  const titleOf = useCallback(
    (id) => paperTitle(library.papers.find((p) => p.id === id) || { id }),
    [library.papers],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await getExamAnalyticsData(scope ? { paperId: scope } : {});
      setData(result);
      setSelectedId((cur) => (result.attempts.some((a) => a.id === cur) ? cur : result.attempts[0]?.id || ""));
    } catch (cause) {
      setError(cause?.message || "Could not load exam history.");
    } finally {
      setLoading(false);
    }
  }, [scope]);

  useEffect(() => {
    load();
  }, [load]);

  const attempts = useMemo(() => {
    const byAttempt = new Map();
    data.responses.forEach((r) => {
      if (!byAttempt.has(r.attemptId)) byAttempt.set(r.attemptId, []);
      byAttempt.get(r.attemptId).push(r);
    });
    return data.attempts.map((attempt) => {
      const responses = (byAttempt.get(attempt.id) || []).map((r) => {
        const hasLiveKey = Number.isInteger(r.question?.correctAnswerIndex);
        const correct = r.isAttempted
          ? hasLiveKey ? r.selectedAnswerIndex === r.question.correctAnswerIndex : Boolean(r.correctAtSubmission)
          : false;
        const marks = r.isAttempted ? (correct ? Number(attempt.positiveMarks) : -Number(attempt.negativeMarks)) : 0;
        return {
          ...r,
          correct,
          marks,
          subject: r.question?.subject?.trim() || "Uncategorised",
          topic: r.question?.topic?.trim() || "Uncategorised",
        };
      });
      const attempted = responses.filter((r) => r.isAttempted).length;
      const correct = responses.filter((r) => r.isAttempted && r.correct).length;
      const score = responses.reduce((s, r) => s + r.marks, 0);
      const maximumMarks = responses.length * Number(attempt.positiveMarks || 0);
      return {
        ...attempt,
        responses,
        attempted,
        correct,
        incorrect: attempted - correct,
        unanswered: responses.length - attempted,
        score,
        maximumMarks,
        scorePct: maximumMarks > 0 ? Math.max(0, Math.round((score / maximumMarks) * 100)) : 0,
        accuracy: percent(correct, attempted),
      };
    });
  }, [data]);

  const totals = useMemo(() => {
    const all = attempts.flatMap((a) => a.responses);
    const attempted = all.filter((r) => r.isAttempted).length;
    const correct = all.filter((r) => r.isAttempted && r.correct).length;
    const max = attempts.reduce((s, a) => s + a.maximumMarks, 0);
    const score = attempts.reduce((s, a) => s + a.score, 0);
    return {
      exams: attempts.length,
      attempted,
      questions: all.length,
      correct,
      accuracy: percent(correct, attempted),
      scoreRate: max > 0 ? Math.round((score / max) * 100) : 0,
      time: all.reduce((s, r) => s + (Number(r.timeSpentMs) || 0), 0),
      avgQuestion: average(all.map((r) => Number(r.timeSpentMs) || 0)),
    };
  }, [attempts]);

  const subjectRows = useMemo(() => groupRows(attempts, (r) => r.subject).sort((a, b) => b.count - a.count), [attempts]);
  const topicRows = useMemo(
    () =>
      groupRows(attempts, (r) => `${r.subject} · ${r.topic}`)
        .filter((r) => r.attempted > 0)
        .sort((a, b) => a.accuracy - b.accuracy || b.count - a.count)
        .slice(0, 8),
    [attempts],
  );
  const trend = useMemo(
    () => [...attempts].reverse().map((a) => ({ id: a.id, pct: a.scorePct, at: a.submittedAt })),
    [attempts],
  );
  const selected = attempts.find((a) => a.id === selectedId) || null;
  const slowest = useMemo(
    () => (selected ? [...selected.responses].sort((a, b) => b.timeSpentMs - a.timeSpentMs).slice(0, 6) : []),
    [selected],
  );

  const removeAttempt = async (attempt) => {
    if (!(await confirm({ title: "Delete this attempt?", message: `${formatDateTime(attempt.submittedAt)} · ${formatMarks(attempt.score)} marks. It will no longer count in your analytics.`, confirmLabel: "Delete attempt", tone: "danger" }))) return;
    try {
      await library.deleteAttempt(attempt.id);
      await load();
      toast.success("Attempt deleted.");
    } catch (e) {
      toast.error(e.message);
    }
  };

  const content = loading ? (
    <p className="muted"><Spinner /> Loading exam history…</p>
  ) : !attempts.length ? (
    <EmptyState icon={BarChart3} title="No completed exams yet"
      action={!embedded && <a className="btn btn-primary" href={hrefTo("papers")}>Go to papers</a>}>
      Submit an exam and its score, timing and accuracy will show up here.
    </EmptyState>
  ) : (
    <>
      <div className="stat-row stat-row-5">
        <Stat label="Exams" value={totals.exams} />
        <Stat label="Accuracy" value={`${totals.accuracy}%`} hint={`${totals.correct}/${totals.attempted} correct`} />
        <Stat label="Score rate" value={`${totals.scoreRate}%`} hint="marks earned ÷ maximum" />
        <Stat label="Attempted" value={`${totals.attempted}/${totals.questions}`} hint={`${totals.questions - totals.attempted} unanswered`} />
        <Stat label="Time per question" value={formatDuration(totals.avgQuestion)} hint={`${formatDuration(totals.time)} total`} />
      </div>

      <section className="panel">
        <h3>Score trend</h3>
        <TrendChart points={trend} />
      </section>

      <div className="split">
        <section className="panel">
          <h3>Subjects</h3>
          <Bars rows={subjectRows} emptyText="No subject data yet." />
        </section>
        <section className="panel">
          <h3>Topics to work on</h3>
          <p className="muted small">Lowest accuracy first.</p>
          <Bars rows={topicRows} emptyText="Add topics to your questions to see topic-level insight." />
        </section>
      </div>

      <section className="panel">
        <h3>Exam history</h3>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Submitted</th>
                {!paperId && <th>Paper</th>}
                <th>Score</th>
                <th>Accuracy</th>
                <th>Attempted</th>
                <th>Time</th>
                <th><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {attempts.map((a) => {
                const unique = new Set(a.responses.map((r) => r.questionId));
                const canRevisit =
                  a.responses.length === a.totalQuestions && unique.size === a.totalQuestions && a.responses.every((r) => r.question);
                return (
                  <tr key={a.id} className={selectedId === a.id ? "is-selected" : ""} onClick={() => setSelectedId(a.id)}>
                    <td>
                      <button type="button" className="row-link" onClick={() => setSelectedId(a.id)}>{formatDateTime(a.submittedAt)}</button>
                    </td>
                    {!paperId && <td>{titleOf(a.paperId)}</td>}
                    <td><strong>{formatMarks(a.score)}</strong> / {formatMarks(a.maximumMarks)}</td>
                    <td>{a.accuracy}%</td>
                    <td>{a.attempted}/{a.totalQuestions}</td>
                    <td>{formatDuration(a.durationMs)}</td>
                    <td className="row-actions">
                      <button type="button" className="btn" disabled={!canRevisit}
                        title={canRevisit ? "Review every question of this exam" : "Some questions of this exam were deleted"}
                        onClick={(e) => { e.stopPropagation(); onRevisit?.(a); }}>
                        Review
                      </button>
                      <button type="button" className="icon-btn" aria-label="Delete attempt"
                        onClick={(e) => { e.stopPropagation(); removeAttempt(a); }}>
                        <Trash2 size={15} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {selected && (
        <div className="split">
          <section className="panel">
            <h3>Where the time went</h3>
            <p className="muted small">{titleOf(selected.paperId)} · {formatDateTime(selected.submittedAt)}</p>
            <ul className="metric-list">
              {slowest.map((r, i) => (
                <li key={r.id}>
                  <span className="rank">{i + 1}</span>
                  <div>
                    <strong>Q{r.question?.questionNumber ?? "?"}</strong>
                    <small>{r.subject} · {r.visitCount} visit{r.visitCount === 1 ? "" : "s"}</small>
                  </div>
                  <b>{formatDuration(r.timeSpentMs)}</b>
                </li>
              ))}
            </ul>
          </section>
          <section className="panel">
            <h3>Question results</h3>
            <div className="stat-row stat-row-4">
              <Stat label="Correct" value={selected.correct} tone="ok" />
              <Stat label="Incorrect" value={selected.incorrect} tone="bad" />
              <Stat label="Unanswered" value={selected.unanswered} />
              <Stat label="Marked" value={selected.responses.filter((r) => r.marked).length} />
            </div>
            <div className="dots" aria-label="Result by question">
              {selected.responses
                .slice()
                .sort((a, b) => (a.questionIndex ?? 0) - (b.questionIndex ?? 0))
                .map((r, i) => (
                  <span key={r.id} className={`dot ${!r.isAttempted ? "dot-skip" : r.correct ? "dot-ok" : "dot-bad"}`}
                    title={`Q${r.question?.questionNumber ?? i + 1}: ${!r.isAttempted ? "unanswered" : r.correct ? "correct" : "incorrect"}`} />
                ))}
            </div>
            {selected.responses.some((r) => !r.question) && (
              <p className="muted small">Some questions were deleted; their recorded result is kept but topic analysis is unavailable for them.</p>
            )}
          </section>
        </div>
      )}
    </>
  );

  return (
    <div className={embedded ? "" : "page"}>
      {!embedded && (
        <header className="page-head">
          <div>
            <h1>Analytics</h1>
            <p className="muted">Based on exams you submit here. Results use the current answer key, so fixing a question updates past analysis.</p>
          </div>
          <div className="head-actions">
            <select aria-label="Filter by paper" value={paperFilter} onChange={(e) => setPaperFilter(e.target.value)}>
              <option value="">All papers</option>
              <option value="custom">Custom exam</option>
              {library.paperList.map((p) => <option key={p.id} value={p.id}>{p.displayTitle}</option>)}
            </select>
            <button type="button" className="btn" onClick={load} disabled={loading}><RefreshCw size={15} /> Refresh</button>
          </div>
        </header>
      )}
      {error && <div className="callout callout-danger" role="alert"><AlertTriangle size={16} /> {error}</div>}
      {content}
    </div>
  );
}

