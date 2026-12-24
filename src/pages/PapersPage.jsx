import { useMemo, useState } from "react";
import { useLibrary } from "../state/LibraryContext.jsx";
import { hrefTo, useNavigate } from "../state/router.js";
import { useConfirm, useToast } from "../ui/Feedback.jsx";
import Menu from "../ui/Menu.jsx";
import { Chip, EmptyState, Progress, SearchInput } from "../ui/Primitives.jsx";
import { BookOpen, Download, FileJson, FileText, Link2, Pencil, Play, Plus, Tags, Trash2 } from "../ui/icons.js";
import TagTopicsDialog from "../features/papers/TagTopicsDialog.jsx";
import ExportQuestionsDialog from "../features/papers/ExportQuestionsDialog.jsx";
import EditPaperDialog from "../features/papers/EditPaperDialog.jsx";
import { downloadBundle } from "../lib/bundle.js";
import { formatClock, formatExamDate, percent, pluralize } from "../lib/format.js";

export const PAPER_SOURCE_LABEL = {
  "tcs-response-sheet": "Response sheet",
  "pdf-response-sheet": "PDF",
  "pdf-answer-key": "Answer key",
  manual: "Manual",
  "legacy-json": "Imported",
};

const SORTS = {
  recent: { label: "Recently added", fn: (a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")) },
  exam: { label: "Exam date", fn: (a, b) => String(b.date || "").localeCompare(String(a.date || "")) },
  name: { label: "Name", fn: (a, b) => a.displayTitle.localeCompare(b.displayTitle) },
};

export function usePaperActions() {
  const library = useLibrary();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(null);
  const [tagging, setTagging] = useState(null);

  const [exporting, setExporting] = useState(null); // { paperId } | null

  const exportPaper = async (paper) => {
    try {
      const counts = await downloadBundle({ paperIds: [paper.id], includeHistory: true });
      toast.success(`Exported ${pluralize(counts.questions, "question")} and ${pluralize(counts.images, "image")}.`);
    } catch (error) {
      toast.error(error.message || "Export failed.");
    }
  };

  const removePaper = async (paper) => {
    const attempts = paper.attemptStats?.attempts || 0;
    const result = await confirm({
      title: `Delete “${paper.displayTitle}”?`,
      message: `This permanently removes the paper, its ${pluralize(paper.total, "question")} and its images from this device. Export it first if you may need it again.`,
      confirmLabel: "Delete paper",
      tone: "danger",
      checkbox: attempts
        ? { label: `Also delete its ${pluralize(attempts, "exam attempt")} from analytics` }
        : undefined,
    });
    if (!result) return false;
    try {
      await library.deletePaper(paper.id, { deleteAttempts: Boolean(result.checked) });
      toast.success("Paper deleted.");
      return true;
    } catch (error) {
      toast.error(error.message || "Could not delete the paper.");
      return false;
    }
  };

  const editDialog = editing && <EditPaperDialog paper={editing} onClose={() => setEditing(null)} />;

  const tagDialog = tagging && <TagTopicsDialog paper={tagging} onClose={() => setTagging(null)} />;

  const exportDialog = exporting && <ExportQuestionsDialog paperId={exporting.paperId} onClose={() => setExporting(null)} />;
  const startExport = (paperId = null) => setExporting({ paperId });

  return { startExport, exportDialog, exportPaper, removePaper, startEdit: setEditing, startTagging: setTagging, editDialog, tagDialog, navigate };
}

export function paperMenuItems(paper, actions, { onDeleted } = {}) {
  return [
    { label: "Edit details", icon: Pencil, onClick: () => actions.startEdit(paper) },
    // { label: "Tag subjects & topics", icon: Tags, onClick: () => actions.startTagging(paper) },
    { label: "Export questions", icon: FileText, onClick: () => actions.startExport(paper.id) },
    { label: "Export backup", icon: Download, onClick: () => actions.exportPaper(paper) },
    {
      label: "Delete paper",
      icon: Trash2,
      tone: "danger",
      onClick: async () => {
        if (await actions.removePaper(paper)) onDeleted?.();
      },
    },
  ];
}

function PaperCard({ paper, actions, onAttempt }) {
  const readyPct = percent(paper.ready, paper.total);
  const { attemptStats: stat } = paper;
  const bestPct = stat.best?.max ? Math.round((stat.best.score / stat.best.max) * 100) : null;
  const meta = [paper.date && formatExamDate(paper.date), paper.shift].filter(Boolean).join(" · ");

  return (
    <article className="paper-card">
      <header>
        <div className="paper-card-title">
          <h3><a href={hrefTo("papers", paper.id)}>{paper.displayTitle}</a></h3>
          {meta && <p className="muted small">{meta}</p>}
        </div>
        <Menu label="More" items={paperMenuItems(paper, actions)} />
      </header>

      <div className="chip-row">
        <Chip>{PAPER_SOURCE_LABEL[paper.importType] || "Paper"}</Chip>
        {paper.bilingual && <Chip tone="brand" title="Questions are available in English and Gujarati">EN + ગુજરાતી</Chip>}
        {paper.sections.slice(0, 3).map((s) => <Chip key={s.name}>{s.name} · {s.count}</Chip>)}
        {paper.sections.length > 3 && <Chip>+{paper.sections.length - 3} more</Chip>}
      </div>

      <div className="paper-card-stats">
        <div>
          <strong>{paper.total}</strong>
          <span>questions</span>
        </div>
        <div>
          <strong>{stat.attempts}</strong>
          <span>{stat.attempts === 1 ? "attempt" : "attempts"}</span>
        </div>
        <div>
          <strong>{bestPct === null ? "—" : `${bestPct}%`}</strong>
          <span>best score</span>
        </div>
      </div>

      <div className="paper-card-ready">
        <Progress value={readyPct} tone={paper.needsReview ? "warn" : "ok"} label="Questions ready for exams" />
        <span className="small">
          {paper.total === 0
            ? "No questions yet"
            : paper.needsReview
              ? <><a href={hrefTo("papers", paper.id, { status: "review" })}>{pluralize(paper.needsReview, "question")} need review</a> · {paper.ready} ready</>
              : "All questions ready"}
        </span>
      </div>

      <footer>
        <button
          type="button"
          className="btn btn-primary"
          disabled={paper.ready === 0}
          title={paper.ready === 0 ? "Add or review questions to enable exams" : undefined}
          onClick={() => onAttempt(paper.id)}
        >
          <Play size={15} /> Attempt exam
        </button>
        <a className="btn" href={hrefTo("papers", paper.id)}>Open</a>
      </footer>
    </article>
  );
}

export default function PapersPage({ onAdd, onAttempt, activeExam, onResume, onDiscardExam }) {
  const library = useLibrary();
  const actions = usePaperActions();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("recent");

  const papers = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return library.paperList
      .filter((p) => !needle || `${p.displayTitle} ${p.shift} ${p.date} ${p.sections.map((s) => s.name).join(" ")}`.toLowerCase().includes(needle))
      .sort(SORTS[sort].fn);
  }, [library.paperList, search, sort]);

  const activePaper = activeExam && (activeExam.paperId === "custom" ? { displayTitle: "Custom exam" } : library.paperList.find((p) => p.id === activeExam.paperId));

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Papers</h1>
          <p className="muted">
            {library.papers.length
              ? `${pluralize(library.papers.length, "paper")} · ${pluralize(library.questions.length, "question")} on this device`
              : "Your question papers live here, on your device."}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {library.papers.length > 0 && (
            <button type="button" className="btn" onClick={() => actions.startExport()}>
              <FileText size={16} /> Export questions
            </button>
          )}
          {library.papers.length > 0 && (
            <button type="button" className="btn" onClick={() => onAttempt("custom")}>
              <Play size={16} /> Custom exam
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={() => onAdd()}>
            <Plus size={16} /> Add paper
          </button>
        </div>
      </header>

      {activeExam && (
        <section className="resume-banner" aria-label="Exam in progress">
          <div>
            <strong>{activeExam.status === "submitted" ? "Finish reviewing your result" : "Exam in progress"}</strong>
            <span className="muted">
              {activePaper?.displayTitle || activeExam.paperId} · {activeExam.answered}/{activeExam.total} answered
              {activeExam.status === "running" &&
                (activeExam.expired
                  ? " · time is up"
                  : activeExam.remainingSeconds !== null
                    ? ` · ${formatClock(activeExam.remainingSeconds)} left`
                    : "")}
            </span>
          </div>
          <div className="resume-actions">
            <button type="button" className="btn btn-primary" onClick={onResume}>
              {activeExam.status === "submitted" ? "Open result" : "Resume exam"}
            </button>
            <button type="button" className="btn btn-quiet" onClick={onDiscardExam}>Discard</button>
          </div>
        </section>
      )}

      {library.papers.length === 0 ? (
        <section className="onboarding">
          <EmptyState icon={BookOpen} title="Add your first paper">
            Practise previous papers in a real exam interface — and keep every attempt for analysis.
          </EmptyState>
          <div className="onboarding-grid">
            {[
              { id: "sheet", icon: Link2, title: "Response-sheet link", text: "Paste the Digialm link from your result email." },
              { id: "pdf", icon: FileText, title: "PDF", text: "Upload your candidate response PDF." },
              { id: "backup", icon: FileJson, title: "Backup file", text: "Restore a PYPA backup or questions JSON." },
              { id: "manual", icon: Pencil, title: "Create manually", text: "Type your own questions and options." },
            ].map((m) => (
              <button key={m.id} type="button" className="onboarding-card" onClick={() => onAdd(m.id)}>
                <m.icon size={22} />
                <strong>{m.title}</strong>
                <span>{m.text}</span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <>
          <div className="toolbar">
            <SearchInput value={search} onChange={setSearch} placeholder="Search papers" />
            <select aria-label="Sort papers" value={sort} onChange={(e) => setSort(e.target.value)}>
              {Object.entries(SORTS).map(([key, s]) => <option key={key} value={key}>{s.label}</option>)}
            </select>
          </div>
          {papers.length === 0 ? (
            <EmptyState icon={BookOpen} title="No papers match">Try a different search.</EmptyState>
          ) : (
            <div className="paper-grid">
              {papers.map((paper) => (
                <PaperCard key={paper.id} paper={paper} actions={actions} onAttempt={onAttempt} />
              ))}
            </div>
          )}
        </>
      )}
      {actions.editDialog}
      {actions.tagDialog}
      {actions.exportDialog}
    </div>
  );
}

