import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { LibraryProvider, useLibrary } from "./state/LibraryContext.jsx";
import { hrefTo, useNavigate, useRoute } from "./state/router.js";
import { useConfirm, useToast } from "./ui/Feedback.jsx";
import { Spinner } from "./ui/Primitives.jsx";
import {
  BarChart3,
  BookOpen,
  Database,
  Layers,
  Plus,
  Tags,
} from "./ui/icons.js";
import AddPaperDialog from "./features/papers/AddPaperDialog.jsx";
import {
  clearActiveExam,
  describeActiveExam,
  readActiveExam,
} from "./features/exam/examStorage.js";
import PapersPage from "./pages/PapersPage.jsx";
import PaperDetailPage from "./pages/PaperDetailPage.jsx";
import QuestionsPage from "./pages/QuestionsPage.jsx";
import TopicsPage from "./pages/TopicsPage.jsx";
import AnalyticsPage from "./pages/AnalyticsPage.jsx";
import BackupPage from "./pages/BackupPage.jsx";

// The exam (and the PDF reader inside the add-paper dialog) are only needed on demand.
const ExamExperience = lazy(() => import("./features/exam/ExamExperience.jsx"));

const NAV = [
  { name: "papers", label: "Papers", icon: BookOpen },
  { name: "questions", label: "Questions", icon: Layers },
  { name: "topics", label: "Topics", icon: Tags },
  { name: "analytics", label: "Analytics", icon: BarChart3 },
  { name: "backup", label: "Backup", icon: Database },
];
const TITLES = {
  papers: "Papers",
  questions: "Question bank",
  topics: "Subjects & topics",
  analytics: "Analytics",
  backup: "Backup & data",
};

const SHARE_URL = "https://pypa-rho.vercel.app/";

function ShareAppButton() {
  const toast = useToast();

  const handleShare = async () => {
    try {
      if (navigator.share) {
        await navigator.share({
          title: "PYPA — Previous-year paper practice",
          url: SHARE_URL,
        });
        return;
      }
      await navigator.clipboard.writeText(SHARE_URL);
      toast.success("App link copied to clipboard.");
    } catch (err) {
      // Ignore user canceling the native share dialog
      if (err?.name !== "AbortError") {
        toast.error("Could not copy link. Share URL: " + SHARE_URL);
      }
    }
  };

  return (
    <button type="button" className="share-link" onClick={handleShare}>
      Share App
    </button>
  );
}

function Brand() {
  return (
    <a className="brand" href={hrefTo("papers")} aria-label="PYPA home">
      <span className="brand-name">
        PYPA<small>Previous-year paper practice</small>
      </span>
    </a>
  );
}

function Shell() {
  const library = useLibrary();
  const route = useRoute();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();

  const [addDialog, setAddDialog] = useState(null); // { method }
  const [session, setSession] = useState(null); // { mode: "new"|"resume"|"review", paperId?, attempt? }
  const [activeExam, setActiveExam] = useState(() =>
    describeActiveExam(readActiveExam()),
  );

  const refreshActiveExam = useCallback(
    () => setActiveExam(describeActiveExam(readActiveExam())),
    [],
  );

  // An exam saved for a paper that has since been deleted can never be resumed; drop it.
  useEffect(() => {
    if (
      library.ready &&
      !library.error &&
      activeExam &&
      activeExam.paperId !== "custom" &&
      !library.papers.some((p) => p.id === activeExam.paperId)
    ) {
      clearActiveExam();
      refreshActiveExam();
    }
  }, [
    library.ready,
    library.error,
    library.papers,
    activeExam,
    refreshActiveExam,
  ]);

  useEffect(() => {
    window.addEventListener("focus", refreshActiveExam);
    return () => window.removeEventListener("focus", refreshActiveExam);
  }, [refreshActiveExam]);

  useEffect(() => {
    document.title = `${TITLES[route.name] || "Papers"} · PYPA`;
    window.scrollTo(0, 0);
  }, [route.name, route.id]);

  // Service-worker update flow (see main.jsx).
  useEffect(() => {
    const onUpdate = (event) =>
      toast.info("A new version of PYPA is ready.", {
        duration: 0,
        action: { label: "Update now", onClick: () => event.detail.apply() },
      });
    const onOffline = () => toast.success("PYPA is ready to use offline.");
    window.addEventListener("pypa:update", onUpdate);
    window.addEventListener("pypa:offline-ready", onOffline);
    return () => {
      window.removeEventListener("pypa:update", onUpdate);
      window.removeEventListener("pypa:offline-ready", onOffline);
    };
  }, [toast]);

  const attempt = async (paperId) => {
    const saved = readActiveExam();
    if (saved) {
      const ok = await confirm({
        title: "An exam is already in progress",
        message:
          "Starting a new exam discards the one in progress. You can resume it from the Papers page instead.",
        confirmLabel: "Discard it and start new",
        tone: "danger",
      });
      if (!ok) return;
      clearActiveExam();
      refreshActiveExam();
    }
    setSession({ mode: "new", paperId });
  };

  const discardActive = async () => {
    const ok = await confirm({
      title: "Discard this exam?",
      message: "Your answers for the exam in progress will be lost.",
      confirmLabel: "Discard exam",
      tone: "danger",
    });
    if (ok) {
      clearActiveExam();
      refreshActiveExam();
    }
  };

  const closeSession = (target) => {
    setSession(null);
    refreshActiveExam();
    // A submitted exam changes attempt counts, best scores and per-question history.
    library.reload().catch(() => {});
    if (target === "analytics") navigate("analytics");
  };

  if (!library.ready) {
    return (
      <div className="boot">
        <Spinner label="Opening your library" />
        <p>Opening your library…</p>
      </div>
    );
  }
  if (library.error) {
    return (
      <div className="boot boot-error" role="alert">
        <h1>PYPA can’t open its local database</h1>
        <p>{library.error}</p>
        <p className="muted small">
          PYPA stores everything in your browser’s IndexedDB. Private/incognito
          windows, blocked site data or a full disk can prevent that.
        </p>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => window.location.reload()}
        >
          Try again
        </button>
      </div>
    );
  }

  let page;
  switch (route.name) {
    case "papers":
      page = route.id ? (
        <PaperDetailPage
          key={route.id}
          paperId={route.id}
          query={route.query}
          onAttempt={attempt}
          onRevisit={(a) => setSession({ mode: "review", attempt: a })}
        />
      ) : (
        <PapersPage
          onAdd={(method) => setAddDialog({ method: method || "sheet" })}
          onAttempt={attempt}
          activeExam={activeExam}
          onResume={() => setSession({ mode: "resume" })}
          onDiscardExam={discardActive}
        />
      );
      break;
    case "questions":
      page = <QuestionsPage query={route.query} />;
      break;
    case "topics":
      page = <TopicsPage />;
      break;
    case "analytics":
      page = (
        <AnalyticsPage
          onRevisit={(a) => setSession({ mode: "review", attempt: a })}
        />
      );
      break;
    case "backup":
      page = <BackupPage />;
      break;
    default:
      page = (
        <PapersPage
          onAdd={(method) => setAddDialog({ method: method || "sheet" })}
          onAttempt={attempt}
          activeExam={activeExam}
          onResume={() => setSession({ mode: "resume" })}
          onDiscardExam={discardActive}
        />
      );
  }

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <aside className="sidebar">
        <Brand />
        <button
          type="button"
          className="btn btn-primary sidebar-add"
          onClick={() => setAddDialog({ method: "sheet" })}
        >
          <Plus size={16} /> Add paper
        </button>
        <nav aria-label="Main">
          {NAV.map((item) => (
            <a
              key={item.name}
              href={hrefTo(item.name)}
              className={`nav-link ${route.name === item.name ? "is-active" : ""}`}
              aria-current={route.name === item.name ? "page" : undefined}
            >
              <item.icon size={18} /> {item.label}
            </a>
          ))}
        </nav>
        <div className="sidebar-foot">
          <ShareAppButton />
          <p>Your data stays on this device.</p>
        </div>
      </aside>

      <div className="app-main">
        <header className="topbar">
          <div className="topbar-brand">
            <Brand />
            <ShareAppButton />
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setAddDialog({ method: "sheet" })}
          >
            <Plus size={16} /> Add
          </button>
        </header>
        <main id="main" tabIndex={-1}>
          {page}
        </main>
      </div>

      <nav className="tabbar" aria-label="Main">
        {NAV.map((item) => (
          <a
            key={item.name}
            href={hrefTo(item.name)}
            className={`tab-link ${route.name === item.name ? "is-active" : ""}`}
            aria-current={route.name === item.name ? "page" : undefined}
          >
            <item.icon size={20} />
            <span>{item.label}</span>
          </a>
        ))}
      </nav>

      {addDialog && (
        <AddPaperDialog
          initialMethod={addDialog.method}
          onClose={() => setAddDialog(null)}
          onAdded={(paperId, options) =>
            navigate(
              "papers",
              paperId,
              options?.addQuestion ? { add: "1" } : undefined,
            )
          }
        />
      )}

      {session && (
        <Suspense
          fallback={
            <div className="exam-overlay">
              <div className="boot">
                <Spinner />
              </div>
            </div>
          }
        >
          <ExamExperience
            questions={library.questions}
            papers={library.papers}
            initialPaperId={session.paperId || ""}
            resume={session.mode === "resume"}
            reviewAttempt={session.mode === "review" ? session.attempt : null}
            onSavePaperSettings={(paperId, examSettings) =>
              library.updatePaper(paperId, { examSettings })
            }
            onToggleStar={(question) =>
              library.toggleStar(question).catch(() => {})
            }
            onSaveNote={(question, notes) =>
              library.updateNotes(question, notes)
            }
            onFixQuestions={(paperId) => {
              closeSession();
              navigate("papers", paperId, { status: "review" });
            }}
            onClose={closeSession}
          />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  const toast = useToast();
  return (
    <LibraryProvider
      onMigrated={(count) =>
        toast.info(
          `Moved ${count} note/star${count === 1 ? "" : "s"} from the old practice mode into your question bank.`,
          { duration: 9000 },
        )
      }
    >
      <Shell />
    </LibraryProvider>
  );
}
