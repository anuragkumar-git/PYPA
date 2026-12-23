import { useState } from "react";
import { useLibrary } from "../state/LibraryContext.jsx";
import { hrefTo, replaceQuery, useNavigate } from "../state/router.js";
import { useToast } from "../ui/Feedback.jsx";
import Menu from "../ui/Menu.jsx";
import { EmptyState, Stat, Tabs } from "../ui/Primitives.jsx";
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  FileText,
  Layers,
  Play,
  Tags,
  Trash2,
} from "../ui/icons.js";
import PaperDetailsForm from "../features/papers/PaperDetailsForm.jsx";
import QuestionBrowser from "../features/questions/QuestionBrowser.jsx";
import AnalyticsPage from "./AnalyticsPage.jsx";
import {
  paperMenuItems,
  PAPER_SOURCE_LABEL,
  usePaperActions,
} from "./PapersPage.jsx";
import { formatExamDate, formatMarks, pluralize } from "../lib/format.js";
import { resolveMarking } from "../lib/marking.js";

function OriginalResult({ analytics, paper }) {
  if (!analytics || !Number.isFinite(analytics.total)) return null;
  // Nothing was marked in the source (answer keys, sheets without responses): every question would just be
  // "unattempted", so there is no result to show.
  if (
    !(analytics.attempted > 0 || analytics.correct > 0 || analytics.wrong > 0)
  )
    return null;

  const marking = resolveMarking(paper);
  const attempted = analytics.attempted || 0;
  const evaluated = (analytics.correct || 0) + (analytics.wrong || 0);
  const attemptRate = analytics.total
    ? (attempted / analytics.total) * 100
    : null;
  const accuracy = evaluated
    ? ((analytics.correct || 0) / evaluated) * 100
    : null;
  const pct = (v) =>
    v == null ? undefined : `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
  const marks =
    (analytics.correct || 0) * marking.positive -
    (analytics.wrong || 0) * marking.negative;

  return (
    <section className="panel">
      <h3>Original result</h3>
      <p className="muted small">
        Taken from the response sheet you imported — separate from exams you
        attempt here.
      </p>
      <div className="stat-row">
        <Stat
          label="Attempted"
          value={attempted}
          hint={
            attemptRate != null ? `${pct(attemptRate)} attempt rate` : undefined
          }
        />
        <Stat
          label="Correct"
          value={analytics.correct ?? "—"}
          hint={accuracy != null ? `${pct(accuracy)} accuracy` : undefined}
        />
        <Stat label="Wrong" value={analytics.wrong ?? "—"} />
        <Stat label="Unattempted" value={analytics.unattempted ?? "—"} />
        <Stat
          label="Marks"
          value={formatMarks(marks)}
          hint={`of ${formatMarks(analytics.total * marking.positive)}`}
        />
      </div>
      <p className="muted small">
        Marking scheme
        {marking.isDefault ? " (default, none in the source)" : ""}: +
        {formatMarks(marking.positive)} / −{formatMarks(marking.negative)}
      </p>
    </section>
  );
}

export default function PaperDetailPage({
  paperId,
  query,
  onAttempt,
  onRevisit,
}) {
  const library = useLibrary();
  const toast = useToast();
  const navigate = useNavigate();
  const actions = usePaperActions();
  const paper = library.paperList.find((p) => p.id === paperId);
  const [tab, setTab] = useState(query.get("tab") || "questions");

  const changeTab = (next) => {
    setTab(next);
    replaceQuery(next === "questions" ? {} : { tab: next });
  };

  if (!paper) {
    return (
      <div className="page">
        <EmptyState
          icon={FileText}
          title="Paper not found"
          action={
            <a className="btn btn-primary" href={hrefTo("papers")}>
              Back to papers
            </a>
          }
        >
          It may have been deleted.
        </EmptyState>
      </div>
    );
  }

  const meta = [paper.date && formatExamDate(paper.date), paper.shift]
    .filter(Boolean)
    .join(" · ");
  const best = paper.attemptStats.best;

  return (
    <div className="page">
      <a className="back-link" href={hrefTo("papers")}>
        <ArrowLeft size={15} /> All papers
      </a>

      <header className="page-head">
        <div>
          <h1>{paper.displayTitle}</h1>
          <p className="muted">
            {meta || "No exam date set"}
            {" · "}
            {PAPER_SOURCE_LABEL[paper.importType] || "Paper"}
          </p>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={paper.ready === 0}
            onClick={() => onAttempt(paper.id)}
          >
            <Play size={15} /> Attempt exam
          </button>
          <button
            type="button"
            className="btn"
            disabled={paper.total === 0}
            onClick={() => actions.startTagging(paper)}
          >
            <Tags size={15} /> Tag topics
          </button>
          <Menu
            label="More"
            items={paperMenuItems(paper, actions, {
              onDeleted: () => navigate("papers"),
            })}
          />
        </div>
      </header>

      <div className="stat-row">
        <Stat label="Questions" value={paper.total} />
        <Stat label="Ready for exams" value={paper.ready} tone="ok" />
        <Stat
          label="Need review"
          value={paper.needsReview}
          tone={paper.needsReview ? "warn" : undefined}
        />
        <Stat
          label="Attempts"
          value={paper.attemptStats.attempts}
          hint={
            best?.max
              ? `Best ${Math.round((best.score / best.max) * 100)}%`
              : undefined
          }
        />
      </div>

      {paper.needsReview > 0 && tab === "questions" && (
        <div className="callout callout-warn">
          <AlertTriangle size={16} />
          <span>
            {pluralize(paper.needsReview, "question")}{" "}
            {paper.needsReview === 1 ? "is" : "are"} left out of exams until
            reviewed.
          </span>
          <button
            type="button"
            className="link-btn"
            onClick={() => navigate("papers", paper.id, { status: "review" })}
          >
            Show them
          </button>
        </div>
      )}

      <Tabs
        value={tab}
        onChange={changeTab}
        label="Paper sections"
        tabs={[
          {
            id: "questions",
            label: "Questions",
            icon: Layers,
            badge: paper.total,
          },
          {
            id: "exams",
            label: "Exam history",
            icon: BarChart3,
            badge: paper.attemptStats.attempts || null,
          },
          { id: "details", label: "Details", icon: FileText },
        ]}
      />

      {tab === "questions" && (
        <QuestionBrowser
          key={query.get("status") || "all"}
          paperId={paper.id}
          initialStatus={query.get("status") || "all"}
          autoAdd={query.get("add") === "1"}
        />
      )}

      {tab === "exams" && (
        <AnalyticsPage paperId={paper.id} embedded onRevisit={onRevisit} />
      )}

      {tab === "details" && (
        <div className="details-grid">
          <section className="panel">
            <h3>Paper details</h3>
            <PaperDetailsForm
              key={paper.id}
              initial={paper}
              submitLabel="Save details"
              autoFocus={false}
              onSubmit={async (values) => {
                try {
                  await library.updatePaper(paper.id, values);
                  toast.success("Details saved.");
                } catch (error) {
                  toast.error(error.message);
                }
              }}
            />
            <dl className="kv">
              <div>
                <dt>Library ID</dt>
                <dd>
                  <code>{paper.id}</code>
                </dd>
              </div>
              {paper.source && (
                <div>
                  <dt>Source</dt>
                  <dd>{paper.source}</dd>
                </div>
              )}
              {paper.createdAt && (
                <div>
                  <dt>Added</dt>
                  <dd>{new Date(paper.createdAt).toLocaleDateString()}</dd>
                </div>
              )}
            </dl>
          </section>
          <div className="stack">
            <OriginalResult analytics={paper.responseAnalytics} paper={paper} />
            <section className="panel danger-zone">
              <h3>Delete this paper</h3>
              <p className="muted small">
                Removes its questions and images from this device. Export a
                backup first if you might need it later.
              </p>
              <button
                type="button"
                className="btn btn-danger"
                onClick={async () => {
                  if (await actions.removePaper(paper)) navigate("papers");
                }}
              >
                <Trash2 size={15} /> Delete paper
              </button>
            </section>
          </div>
        </div>
      )}
      {actions.editDialog}
      {actions.tagDialog}
      {actions.exportDialog}
    </div>
  );
}
