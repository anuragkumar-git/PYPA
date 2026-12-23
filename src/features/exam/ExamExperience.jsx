import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Flag,
  Pencil,
  Play,
  Star,
  X,
  SquareArrowRightExit,
  AlarmClockOff,
} from "../../ui/icons.js";
import Modal from "../../ui/Modal.jsx";
import { Field, NotesPreview, Segmented } from "../../ui/Primitives.jsx";
import { useConfirm } from "../../ui/Feedback.jsx";
import useUnsavedGuard from "../../ui/useUnsavedGuard.js";
import {
  Explanation,
  OptionList,
  QuestionStem,
} from "../../components/QuestionView.jsx";
import ScopePicker from "../papers/ScopePicker.jsx";
import { CUSTOM_ID, filterByScope } from "../../lib/questionScope.js";
import { saveExamAttempt } from "../../db.js";
import { pinPaperImages } from "../../lib/imageStore.js";
import { LABELS } from "../../lib/constants.js";
import { resolveMarking } from "../../lib/marking.js";
import {
  LANGUAGES,
  hasTranslation,
  isBilingual,
  localizeQuestion,
  paperLanguages,
} from "../../lib/language.js";
import { formatClock, formatDateTime, formatMarks } from "../../lib/format.js";
import { isQuestionReady, paperTitle, sortByNumber } from "../../lib/schema.js";
import {
  clearActiveExam,
  persistActiveExam,
  readActiveExam,
} from "./examStorage.js";

function asMinutes(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : "";
}
const CUSTOM_KEY = "pypa-custom-exam";
const PARTS = ["Part A", "Part B", "Part C", "Part D"];

function readCustomSettings() {
  try {
    return JSON.parse(localStorage.getItem(CUSTOM_KEY)) || {};
  } catch {
    return {};
  }
}

// Stable pseudo-random rank, so a limited pick does not reshuffle on every render.
const rank = (text) => [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0;

/** A section is a Part (grouped subjects) or else a single subject. Parts come first. */
function makeSections(questions, saved = [], groups = {}) {
  const grouped = new Map();
  questions.forEach((q) => {
    const subject = q.subject || "General";
    const name = groups[subject] || subject;
    if (!grouped.has(name)) grouped.set(name, []);
    grouped.get(name).push(q);
  });
  const order = (name) => (PARTS.includes(name) ? PARTS.indexOf(name) : PARTS.length);
  return [...grouped.entries()]
    .sort(([a], [b]) => order(a) - order(b))
    .map(([name, qs]) => ({
      name,
      questionIds: [...qs].sort((a, b) => (a.subject || "").localeCompare(b.subject || "")).map((q) => q.id),
      durationMinutes: asMinutes(saved.find((s) => s.name === name)?.durationMinutes),
    }));
}
function stopQuestionClock(answers, questionId, at = Date.now()) {
  if (!questionId || !answers?.[questionId]) return answers;
  const answer = answers[questionId];
  const elapsed = answer.activeSince
    ? Math.max(0, at - Number(answer.activeSince))
    : 0;
  return {
    ...answers,
    [questionId]: {
      ...answer,
      timeSpentMs: Math.max(0, Number(answer.timeSpentMs) || 0) + elapsed,
      activeSince: null,
    },
  };
}

function applyAnswerChange(
  answers,
  questionId,
  nextAnswerIndex,
  at = Date.now(),
) {
  const previous = answers[questionId] || {};
  if (previous.answerIndex === nextAnswerIndex) return answers;
  const changes = previous.answerChanges || [];
  return {
    ...answers,
    [questionId]: {
      ...previous,
      answerIndex: nextAnswerIndex,
      answerChangeCount: (Number(previous.answerChangeCount) || 0) + 1,
      answerChanges: [
        ...changes,
        {
          from: Number.isInteger(previous.answerIndex)
            ? previous.answerIndex
            : null,
          to: Number.isInteger(nextAnswerIndex) ? nextAnswerIndex : null,
          at,
        },
      ],
    },
  };
}

function statusOf(answer) {
  if (!answer?.visited) return "not-visited";
  if (Number.isInteger(answer.answerIndex) && answer.marked)
    return "answered-marked";
  if (Number.isInteger(answer.answerIndex)) return "answered";
  if (answer.marked) return "marked";
  return "not-answered";
}

/**
 * Exam simulation: setup -> running -> result, plus read-only review of a submitted attempt.
 * Questions are drawn with the shared renderer (components/QuestionView) used everywhere.
 *
 * props.initialPaperId  paper preselected in the setup screen
 * props.resume          restore the saved in-progress exam instead of showing setup
 * props.reviewAttempt   open a submitted attempt (from analytics) in read-only review
 * props.onClose(target) called when the overlay should close; target "analytics" asks the
 *                       app to show the analytics page
 */
export default function ExamExperience({
  questions,
  papers,
  initialPaperId = "",
  resume = false,
  onSavePaperSettings,
  onFixQuestions,
  onToggleStar,
  onSaveNote,
  reviewAttempt = null,
  onClose,
}) {
  const confirmDialog = useConfirm();
  const paperIds = useMemo(
    () =>
      [...new Set(questions.map((q) => q.paperId))].sort((a, b) =>
        paperTitle(papers.find((p) => p.id === a) || { id: a }).localeCompare(
          paperTitle(papers.find((p) => p.id === b) || { id: b }),
        ),
      ),
    [questions],
  );
  const [paperId, setPaperId] = useState(initialPaperId || paperIds[0] || "");
  const isCustom = paperId === CUSTOM_ID;
  const selectedPaper = isCustom
    ? { id: CUSTOM_ID, examSettings: readCustomSettings() }
    : papers.find((p) => p.id === paperId) || {};
  const [scopePapers, setScopePapers] = useState(() => new Set(questions.map((q) => q.paperId)));
  const [picked, setPicked] = useState(() => new Set());
  const [limit, setLimit] = useState("");
  const [seed] = useState(() => String(Math.random()));
  const scoped = useMemo(
    () =>
      isCustom
        ? filterByScope(questions, scopePapers, picked)
        : questions.filter((q) => q.paperId === paperId),
    [questions, paperId, isCustom, scopePapers, picked],
  );
  const paperQuestions = useMemo(() => {
    const ready = scoped.filter(isQuestionReady);
    if (!isCustom) return sortByNumber(ready);
    const chosen = limit && limit < ready.length
      ? [...ready].sort((a, b) => rank(seed + a.id) - rank(seed + b.id)).slice(0, limit)
      : ready;
    return [...chosen].sort((a, b) => a.paperId.localeCompare(b.paperId) || a.questionNumber - b.questionNumber);
  }, [scoped, isCustom, limit, seed]);
  const excludedCount = useMemo(
    () => scoped.length - scoped.filter(isQuestionReady).length,
    [scoped],
  );
  const paperBilingual = useMemo(
    () => isBilingual(paperQuestions),
    [paperQuestions],
  );
  const paperLangs = useMemo(
    () => paperLanguages(paperQuestions),
    [paperQuestions],
  );
  const savedSettings = selectedPaper.examSettings || {};
  const [navigation, setNavigation] = useState(
    savedSettings.sectionNavigation === "timed"
      ? "free"
      : savedSettings.sectionNavigation || "free",
  );
  const [overallMinutes, setOverallMinutes] = useState(
    asMinutes(savedSettings.overallDurationMinutes),
  );
  // paper's own scheme, else the default +1 / −0.25
  const paperMarking = resolveMarking(selectedPaper);
  const [positive, setPositive] = useState(
    savedSettings.positiveMarks ?? paperMarking.positive,
  );
  const [negative, setNegative] = useState(
    savedSettings.negativeMarks ?? paperMarking.negative,
  );
  const [saveDefaults, setSaveDefaults] = useState(false);
  const [language, setLanguage] = useState(savedSettings.language || "en");
  const [groups, setGroups] = useState(savedSettings.groups || {});
  const [sections, setSections] = useState(() =>
    makeSections(paperQuestions, savedSettings.sections, savedSettings.groups),
  );
  const [exam, setExam] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [setupError, setSetupError] = useState("");
  const [attemptSaveError, setAttemptSaveError] = useState("");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [reviewOrigin, setReviewOrigin] = useState("analytics");
  const [timingMode, setTimingMode] = useState(() =>
    savedSettings.sections?.some((s) => asMinutes(s.durationMinutes) !== "")
      ? "sectional"
      : savedSettings.overallDurationMinutes
        ? "overall"
        : "none",
  );
  const paletteGridRef = useRef(null);
  const examRef = useRef(null);
  examRef.current = exam;
  useEffect(() => {
    if (reviewAttempt || !resume) return;
    const savedExam = resume ? readActiveExam() : null;
    if (savedExam) {
      const savedQuestionIds =
        savedExam.questionIds || savedExam.questions?.map((q) => q.id) || [];
      const restoredQuestions = savedQuestionIds
        .map((id) => questions.find((item) => item.id === id))
        .filter(Boolean);

      if (
        restoredQuestions.length &&
        restoredQuestions.length === savedQuestionIds.length
      ) {
        const restored = {
          ...savedExam,
          questions: restoredQuestions,
          currentQuestionId: restoredQuestions.some(
            (q) => q.id === savedExam.currentQuestionId,
          )
            ? savedExam.currentQuestionId
            : restoredQuestions[0].id,
          answers: { ...(savedExam.answers || {}) },
        };
        // Time away is not exam time: push every absolute deadline (and the start) forward by the
        // length of the pause. It ran from `pausedAt` (explicit pause / page hide) or, after a crash
        // or killed tab, from the last one-second heartbeat.
        if (restored.status === "running") {
          const resumedAt = Date.now();
          const frozenAt =
            Number(restored.pausedAt) ||
            Number(restored.lastTickAt) ||
            resumedAt;
          const away = Math.max(0, resumedAt - frozenAt);
          const shift = (t) =>
            Number.isFinite(Number(t)) && t ? Number(t) + away : t;
          restored.startedAt = shift(restored.startedAt);
          restored.overallDeadline = shift(restored.overallDeadline);
          restored.sections = (restored.sections || []).map((section) => ({
            ...section,
            startedAt: shift(section.startedAt),
            deadline: shift(section.deadline),
          }));
          restored.pausedAt = null;
          restored.lastTickAt = resumedAt;
        }
        // Do not count time while the app was closed or the exam was suspended.
        const restoredActiveId = restored.currentQuestionId;
        if (restored.answers[restoredActiveId]) {
          restored.answers[restoredActiveId] = {
            ...restored.answers[restoredActiveId],
            activeSince: Date.now(),
          };
        }

        restored.answers = Object.fromEntries(
          restoredQuestions.map((question) => {
            const answer = restored.answers[question.id] || {};
            return [
              question.id,
              {
                answerIndex: Number.isInteger(answer.answerIndex)
                  ? answer.answerIndex
                  : null,
                visited: Boolean(answer.visited),
                marked: Boolean(answer.marked),
                timeSpentMs: Math.max(0, Number(answer.timeSpentMs) || 0),
                visitCount: Math.max(
                  0,
                  Number(answer.visitCount) || (answer.visited ? 1 : 0),
                ),
                answerChangeCount: Math.max(
                  0,
                  Number(answer.answerChangeCount) || 0,
                ),
                answerChanges: Array.isArray(answer.answerChanges)
                  ? answer.answerChanges
                  : [],
                activeSince:
                  question.id === restored.currentQuestionId &&
                  restored.status === "running"
                    ? document.hidden
                      ? null
                      : Date.now()
                    : null,
              },
            ];
          }),
        );
        setPaperId(savedExam.paperId);
        setExam(restored);
      } else {
        // Some questions were deleted since the exam started; it cannot be rebuilt faithfully.
        clearActiveExam();
        setSetupError(
          "The saved exam could not be resumed because some of its questions no longer exist.",
        );
      }
    }
  }, []);

  // Build an immutable, read-only exam view from the selected analytics record.
  useEffect(() => {
    if (!reviewAttempt) return;
    const responses = [...(reviewAttempt.responses || [])];
    const configuredOrder = (reviewAttempt.config?.sections || []).flatMap(
      (section) => section.questionIds || [],
    );
    const configuredPosition = new Map(
      configuredOrder.map((id, index) => [id, index]),
    );
    responses.sort((a, b) => {
      if (
        Number.isInteger(a.questionIndex) &&
        Number.isInteger(b.questionIndex)
      ) {
        return a.questionIndex - b.questionIndex;
      }
      const aNumber = Number(a.question?.questionNumber);
      const bNumber = Number(b.question?.questionNumber);
      if (
        Number.isFinite(aNumber) &&
        Number.isFinite(bNumber) &&
        aNumber !== bNumber
      ) {
        return aNumber - bNumber;
      }
      return (
        (configuredPosition.get(a.questionId) ?? 0) -
        (configuredPosition.get(b.questionId) ?? 0)
      );
    });
    const reviewQuestions = responses
      .map((response) => response.question)
      .filter(Boolean);
    const answers = Object.fromEntries(
      responses.map((response) => [
        response.questionId,
        {
          answerIndex: Number.isInteger(response.selectedAnswerIndex)
            ? response.selectedAnswerIndex
            : null,
          visited: Boolean(response.visited),
          marked: Boolean(response.marked),
          timeSpentMs: Math.max(0, Number(response.timeSpentMs) || 0),
          visitCount: Math.max(0, Number(response.visitCount) || 0),
          answerChangeCount: Math.max(
            0,
            Number(response.answerChangeCount) || 0,
          ),
          answerChanges: Array.isArray(response.answerChanges)
            ? response.answerChanges
            : [],
          activeSince: null,
        },
      ]),
    );
    const availableIds = new Set(
      reviewQuestions.map((question) => question.id),
    );
    let reviewSections = (reviewAttempt.config?.sections || [])
      .map((section) => ({
        name: section.name || "General",
        questionIds: (section.questionIds || []).filter((id) =>
          availableIds.has(id),
        ),
        durationSeconds: section.durationSeconds ?? null,
        deadline: null,
        locked: false,
      }))
      .filter((section) => section.questionIds.length);
    if (!reviewSections.length)
      reviewSections = makeSections(reviewQuestions).map((section) => ({
        ...section,
        deadline: null,
        locked: false,
      }));
    if (!reviewQuestions.length) {
      setSetupError("The questions for this exam are no longer available.");
      return;
    }
    setPaperId(reviewAttempt.paperId);
    setNow(Number(reviewAttempt.submittedAt) || Date.now());
    setExam({
      id: reviewAttempt.id,
      paperId: reviewAttempt.paperId,
      status: "review",
      startedAt: reviewAttempt.startedAt,
      submittedAt: reviewAttempt.submittedAt,
      questions: reviewQuestions,
      answers,
      sections: reviewSections,
      currentQuestionId: reviewQuestions[0].id,
      config: {
        sectionNavigation: "free",
        sectionalTiming: false,
        positiveMarks: Number(reviewAttempt.positiveMarks) || 0,
        negativeMarks: Number(reviewAttempt.negativeMarks) || 0,
        overallDurationSeconds: reviewAttempt.durationMs
          ? Math.round(reviewAttempt.durationMs / 1000)
          : null,
      },
      finishReason: reviewAttempt.finishReason || "manual",
    });
  }, [reviewAttempt]);

  useEffect(() => {
    setSections((prev) =>
      makeSections(paperQuestions, [...prev, ...(savedSettings.sections || [])], groups),
    );
  }, [paperQuestions, groups]);

  // A mixed exam takes the source marking when all chosen papers agree on it.
  const sourceMarks = isCustom
    ? [...new Set(paperQuestions.map((q) => q.paperId))].map((id) => {
        const m = resolveMarking(papers.find((p) => p.id === id) || {});
        return `${m.positive}|${m.negative}`;
      })
    : [];
  const marksKey = [...new Set(sourceMarks)].sort().join(",");
  useEffect(() => {
    if (!isCustom || !marksKey || marksKey.includes(",") || savedSettings.positiveMarks != null) return;
    const [plus, minus] = marksKey.split("|").map(Number);
    setPositive(plus);
    setNegative(minus);
  }, [marksKey, isCustom]);

  useEffect(() => {
    setNavigation(
      savedSettings.sectionNavigation === "timed"
        ? "free"
        : savedSettings.sectionNavigation || "free",
    );
    setOverallMinutes(asMinutes(savedSettings.overallDurationMinutes));
    setPositive(
      savedSettings.positiveMarks ?? resolveMarking(selectedPaper).positive,
    );
    setNegative(
      savedSettings.negativeMarks ?? resolveMarking(selectedPaper).negative,
    );
    setGroups(savedSettings.groups || {});
    setSections(makeSections(paperQuestions, savedSettings.sections, savedSettings.groups));
    setSaveDefaults(false);
    setLanguage(savedSettings.language || "en");
    setSetupError("");
    setTimingMode(
      savedSettings.sections?.some((s) => asMinutes(s.durationMinutes) !== "")
        ? "sectional"
        : savedSettings.overallDurationMinutes
          ? "overall"
          : "none",
    );
  }, [paperId]); // intentionally reset setup when paper changes

  useEffect(() => {
    if (!exam || exam.status !== "running") return undefined;
    const id = window.setInterval(() => {
      const tickAt = Date.now();
      setNow(tickAt);
      // Persist active-question time at one-second granularity. Besides making
      // timing accurate across revisits, this limits crash/reload loss to ~1s.
      // lastTickAt is the heartbeat the resume logic falls back on if the tab was killed without a pause.
      setExam((prev) => {
        if (!prev || prev.status !== "running") return prev;
        const activeId = prev.currentQuestionId;
        const answer = prev.answers[activeId];
        if (document.hidden || !answer?.activeSince)
          return { ...prev, lastTickAt: tickAt, pausedAt: null };
        {
          const elapsed = Math.max(0, tickAt - Number(answer.activeSince));
          if (!elapsed) return { ...prev, lastTickAt: tickAt, pausedAt: null };
          return {
            ...prev,
            lastTickAt: tickAt,
            pausedAt: null, // still running, so any earlier pause marker is stale
            answers: {
              ...prev.answers,
              [activeId]: {
                ...answer,
                timeSpentMs:
                  Math.max(0, Number(answer.timeSpentMs) || 0) + elapsed,
                activeSince: tickAt,
              },
            },
          };
        }
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [exam?.status]);

  useEffect(() => {
    if (exam && exam.status !== "review") {
      persistActiveExam(exam);
    }
  }, [exam]);

  // Load every image of the running exam once so moving between questions never flashes.
  useEffect(() => {
    if (!exam?.paperId) return undefined;
    let releases = [];
    let cancelled = false;
    [...new Set(exam.questions.map((q) => q.paperId))].forEach((id) =>
      pinPaperImages(id)
        .then((release) => (cancelled ? release() : releases.push(release)))
        .catch(() => {}),
    );
    return () => {
      cancelled = true;
      releases.forEach((release) => release());
    };
  }, [exam?.id]);

  // Pause the active question clock while the tab is hidden, and resume only
  // when it becomes visible again. This avoids counting background time.
  useEffect(() => {
    if (exam?.status !== "running") return undefined;
    const handleVisibility = () => {
      const at = Date.now();
      setExam((prev) => {
        if (!prev || prev.status !== "running") return prev;
        const activeId = prev.currentQuestionId;
        if (document.hidden) {
          return {
            ...prev,
            answers: stopQuestionClock(prev.answers, activeId, at),
          };
        }
        const answer = prev.answers[activeId];
        if (!answer || answer.activeSince) return prev;
        return {
          ...prev,
          answers: {
            ...prev.answers,
            [activeId]: { ...answer, activeSince: at },
          },
        };
      });
    };
    const handlePageHide = () => {
      const current = examRef.current;
      if (!current || current.status !== "running") return;
      const at = Date.now();
      const paused = {
        ...current,
        pausedAt: at,
        answers: stopQuestionClock(
          current.answers,
          current.currentQuestionId,
          at,
        ),
      };
      persistActiveExam(paused);
      setExam(paused);
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handleVisibility);
    };
  }, [exam?.status]);

  // Save submitted attempts once. The database transaction is idempotent by
  // attempt id, so repeated effects or recovery cannot create duplicates.
  useEffect(() => {
    if (exam?.status !== "submitted") return undefined;
    let cancelled = false;
    setAttemptSaveError("");
    saveExamAttempt(exam, exam.questions)
      .then(() => {
        if (!cancelled) setAttemptSaveError("");
      })
      .catch((error) => {
        if (!cancelled) {
          setAttemptSaveError(
            error?.message || "Could not save this exam to analytics.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [exam?.id, exam?.status, exam?.submittedAt]);

  const activeSections = exam?.sections || sections;
  const setupHasAnySectionTime = sections.some(
    (section) => asMinutes(section.durationMinutes) !== "",
  );
  const setupHasAllSectionTimes =
    sections.length > 0 &&
    sections.every((section) => asMinutes(section.durationMinutes) !== "");
  const setupSectionTotalMinutes = setupHasAllSectionTimes
    ? sections.reduce(
        (total, section) => total + Number(section.durationMinutes),
        0,
      )
    : null;

  const sectionByQuestion = useMemo(() => {
    const map = {};
    activeSections.forEach((section, index) =>
      section.questionIds.forEach((id) => {
        map[id] = index;
      }),
    );
    return map;
  }, [activeSections]);

  const reviewMode = exam?.status === "review";
  const currentQuestion =
    exam?.questions.find((q) => q.id === exam.currentQuestionId) || null;
  const currentQuestionIndex = exam
    ? exam.questions.findIndex((q) => q.id === exam.currentQuestionId)
    : -1;
  const currentSectionIndex = currentQuestion
    ? (sectionByQuestion[currentQuestion.id] ?? 0)
    : 0;
  const currentSection = exam?.sections[currentSectionIndex];
  const sectionalTiming = Boolean(exam?.config?.sectionalTiming);
  const currentSectionExpired = Boolean(
    sectionalTiming &&
    currentSection?.deadline &&
    currentSection.deadline <= Date.now(),
  );
  const currentSectionQuestionIds = currentSection?.questionIds || [];
  const currentSectionQuestionPosition = currentQuestion
    ? currentSectionQuestionIds.indexOf(currentQuestion.id)
    : -1;
  const previousQuestionId = reviewMode
    ? exam?.questions[currentQuestionIndex - 1]?.id
    : sectionalTiming
      ? currentSectionQuestionIds[currentSectionQuestionPosition - 1]
      : exam?.questions[currentQuestionIndex - 1]?.id;
  const nextQuestionId = reviewMode
    ? exam?.questions[currentQuestionIndex + 1]?.id
    : sectionalTiming
      ? currentSectionQuestionIds[currentSectionQuestionPosition + 1]
      : exam?.questions[currentQuestionIndex + 1]?.id;

  const overallRemaining = exam?.overallDeadline
    ? Math.max(0, Math.ceil((exam.overallDeadline - now) / 1000))
    : null;
  const sectionRemaining = currentSection?.deadline
    ? Math.max(0, Math.ceil((currentSection.deadline - now) / 1000))
    : null;

  // Keep the active question visible inside the palette.
  // Scroll only the palette, never the entire page.
  useEffect(() => {
    if (
      !exam ||
      !["running", "review"].includes(exam.status) ||
      currentQuestionIndex < 0
    )
      return;

    const grid = paletteGridRef.current;
    const item = grid?.querySelector(
      `[data-palette-index="${currentQuestionIndex}"]`,
    );

    if (!grid || !item) return;

    const gridRect = grid.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();

    if (itemRect.top < gridRect.top) {
      grid.scrollTop -= gridRect.top - itemRect.top;
    } else if (itemRect.bottom > gridRect.bottom) {
      grid.scrollTop += itemRect.bottom - gridRect.bottom;
    }
  }, [currentQuestionIndex, exam?.status]);

  useEffect(() => {
    if (!exam || exam.status !== "running") return;

    // Overall-only mode: reaching the overall deadline submits the exam.
    if (!exam.config?.sectionalTiming && overallRemaining === 0) {
      finishExam("time");
      return;
    }

    // Sectional mode: section deadlines are cumulative and absolute. If the
    // browser was suspended, skip every section whose deadline has passed.
    if (
      exam.config?.sectionalTiming &&
      currentSection &&
      !currentSection.locked &&
      currentSection.deadline &&
      now >= currentSection.deadline
    ) {
      setExam((prev) => {
        if (!prev || prev.status !== "running") return prev;

        const nextIndex = prev.sections.findIndex(
          (section, index) =>
            index > currentSectionIndex && section.deadline > now,
        );
        const expiredSections = prev.sections.map((section) =>
          section.deadline && section.deadline <= now
            ? { ...section, locked: true }
            : section,
        );

        // The final timed section has expired: submit automatically.
        const stoppedAnswers = stopQuestionClock(
          prev.answers,
          prev.currentQuestionId,
          now,
        );
        if (nextIndex < 0) {
          return {
            ...prev,
            answers: stoppedAnswers,
            sections: expiredSections,
            status: "submitted",
            submittedAt: now,
            finishReason: "section-time",
          };
        }

        const nextQuestionId = expiredSections[nextIndex].questionIds[0];
        if (!nextQuestionId) {
          return {
            ...prev,
            answers: stoppedAnswers,
            sections: expiredSections,
            status: "submitted",
            submittedAt: now,
            finishReason: "section-time",
          };
        }

        return {
          ...prev,
          sections: expiredSections,
          currentQuestionId: nextQuestionId,
          answers: {
            ...stoppedAnswers,
            [nextQuestionId]: {
              ...stoppedAnswers[nextQuestionId],
              visited: true,
              visitCount:
                (Number(stoppedAnswers[nextQuestionId]?.visitCount) || 0) + 1,
              activeSince: document.hidden ? null : now,
            },
          },
        };
      });
    }
  }, [
    now,
    exam?.status,
    exam?.config?.sectionalTiming,
    currentSectionIndex,
    currentSection?.deadline,
    currentSection?.locked,
    overallRemaining,
  ]);

  async function startExam() {
    if (!paperQuestions.length) return;

    const hasAnySectionTime = sections.some(
      (section) => asMinutes(section.durationMinutes) !== "",
    );
    const hasAllSectionTimes =
      sections.length > 0 &&
      sections.every((section) => asMinutes(section.durationMinutes) !== "");

    if (timingMode === "sectional" && !hasAllSectionTimes) {
      setSetupError(
        "Enter a time limit for every section, or choose another timer type.",
      );
      return;
    }
    if (timingMode === "overall" && !overallMinutes) {
      setSetupError("Enter the total duration, or choose “No timer”.");
      return;
    }

    if (hasAnySectionTime && !hasAllSectionTimes) {
      setSetupError(
        "Sectional timing must be configured for every section, or cleared from every section.",
      );
      return;
    }

    if (
      hasAllSectionTimes &&
      sections.some(
        (section) =>
          Number(section.durationMinutes) < 1 ||
          Number(section.durationMinutes) > 1440 ||
          !Number.isInteger(Number(section.durationMinutes)),
      )
    ) {
      setSetupError(
        "Each section duration must be a whole number between 1 and 1440 minutes.",
      );
      return;
    }

    const positiveMarks = Number(positive);
    const negativeMarks = Number(negative);
    if (
      !Number.isFinite(positiveMarks) ||
      positiveMarks < 0 ||
      !Number.isFinite(negativeMarks) ||
      negativeMarks < 0
    ) {
      setSetupError("Marks and penalties must be valid non-negative numbers.");
      return;
    }

    if (
      !hasAnySectionTime &&
      overallMinutes &&
      (!Number.isFinite(Number(overallMinutes)) ||
        Number(overallMinutes) < 1 ||
        Number(overallMinutes) > 1440)
    ) {
      setSetupError("Overall duration must be between 1 and 1440 minutes.");
      return;
    }

    const sectionalTotalMinutes = hasAllSectionTimes
      ? sections.reduce(
          (total, section) => total + Number(section.durationMinutes),
          0,
        )
      : 0;
    const sectionalTotalSeconds = sectionalTotalMinutes * 60;

    // Save settings before starting the clock so a slow IndexedDB write does
    // not consume the user's first section time.
    if (saveDefaults) {
      try {
        const save = isCustom
          ? (_, value) => localStorage.setItem(CUSTOM_KEY, JSON.stringify(value))
          : onSavePaperSettings;
        await save?.(paperId, {
          groups,
          // Keep the user's non-timed preference for the case where they later
          // clear all section timers. Timed mode itself is derived at runtime.
          sectionNavigation: navigation,
          overallDurationMinutes: hasAllSectionTimes
            ? null
            : overallMinutes || null,
          positiveMarks,
          negativeMarks,
          language: paperBilingual ? language : null,
          sections: sections.map(({ name, durationMinutes }) => ({
            name,
            durationMinutes: durationMinutes || null,
          })),
        });
      } catch (error) {
        setSetupError(error?.message || "Could not save paper settings.");
        return;
      }
    }

    const start = Date.now();
    let cumulativeSeconds = 0;
    const configuredSections = sections.map((section) => {
      const durationSeconds = hasAllSectionTimes
        ? Number(section.durationMinutes) * 60
        : null;
      const sectionStart = hasAllSectionTimes
        ? start + cumulativeSeconds * 1000
        : null;
      cumulativeSeconds += durationSeconds || 0;
      return {
        ...section,
        durationSeconds,
        startedAt: sectionStart,
        deadline: hasAllSectionTimes ? start + cumulativeSeconds * 1000 : null,
        locked: false,
      };
    });

    const byId = new Map(paperQuestions.map((q) => [q.id, q]));
    const ordered = configuredSections.flatMap((s) => s.questionIds.map((id) => byId.get(id)).filter(Boolean));
    const first = ordered[0];
    const next = {
      id: `exam-${start}-${Math.random().toString(36).slice(2, 8)}`,
      paperId,
      status: "running",
      language:
        paperBilingual && paperLangs.includes(language) ? language : "en",
      startedAt: start,
      submittedAt: null,
      questions: ordered,
      answers: Object.fromEntries(
        ordered.map((q) => [
          q.id,
          {
            answerIndex: null,
            visited: q.id === first.id,
            marked: false,
            timeSpentMs: 0,
            visitCount: q.id === first.id ? 1 : 0,
            answerChangeCount: 0,
            answerChanges: [],
            activeSince: q.id === first.id ? start : null,
          },
        ]),
      ),
      sections: configuredSections,
      currentQuestionId: first.id,
      config: {
        sectionNavigation: hasAllSectionTimes ? "timed" : navigation,
        sectionalTiming: hasAllSectionTimes,
        positiveMarks,
        negativeMarks,
        overallDurationSeconds: hasAllSectionTimes
          ? sectionalTotalSeconds
          : overallMinutes
            ? Number(overallMinutes) * 60
            : null,
        totalDurationSeconds: hasAllSectionTimes ? sectionalTotalSeconds : null,
      },
      // Section deadlines collectively define the total duration in sectional
      // mode, so no second overall deadline is created.
      overallDeadline:
        !hasAllSectionTimes && overallMinutes
          ? start + Number(overallMinutes) * 60000
          : null,
    };

    setSetupError("");
    setNow(start);
    setExam(next);
  }

  function navigateTo(questionId) {
    if (
      !exam ||
      !["running", "review"].includes(exam.status) ||
      questionId === exam.currentQuestionId
    )
      return;
    if (exam.status === "review") {
      if (!exam.questions.some((question) => question.id === questionId))
        return;
      setExam((prev) =>
        prev?.status === "review"
          ? { ...prev, currentQuestionId: questionId }
          : prev,
      );
      return;
    }

    const targetIndex = sectionByQuestion[questionId];
    const activeIndex = sectionByQuestion[exam.currentQuestionId] ?? 0;
    const targetSection = exam.sections[targetIndex];
    if (!targetSection || targetSection.locked) return;

    // Sectional timing is strict: no early entry to future sections and no
    // return to an earlier section, even through the palette or tabs.
    if (exam.config?.sectionalTiming && targetIndex !== activeIndex) return;

    if (targetSection.deadline && targetSection.deadline <= Date.now()) {
      // The timer effect performs the lock + automatic transition. Trigger a
      // clock refresh so a delayed interval cannot leave an expired section open.
      setNow(Date.now());
      return;
    }

    if (
      !exam.config?.sectionalTiming &&
      exam.config.sectionNavigation === "sequential" &&
      targetIndex !== activeIndex &&
      targetIndex !== activeIndex + 1 &&
      targetIndex !== activeIndex - 1
    ) {
      return;
    }

    setExam((prev) => {
      if (!prev || prev.status !== "running") return prev;
      const target = prev.sections[targetIndex];
      if (!target || target.locked) return prev;
      if (prev.config?.sectionalTiming && targetIndex !== activeIndex)
        return prev;
      const at = Date.now();
      const stoppedAnswers = stopQuestionClock(
        prev.answers,
        prev.currentQuestionId,
        at,
      );
      return {
        ...prev,
        currentQuestionId: questionId,
        answers: {
          ...stoppedAnswers,
          [questionId]: {
            ...stoppedAnswers[questionId],
            visited: true,
            visitCount:
              (Number(stoppedAnswers[questionId]?.visitCount) || 0) + 1,
            activeSince: at,
          },
        },
      };
    });
  }
  function updateAnswer(answerIndex) {
    if (
      !currentQuestion ||
      exam?.status !== "running" ||
      currentSection?.locked
    )
      return;
    if (sectionalTiming && currentSection?.deadline <= Date.now()) {
      setNow(Date.now());
      return;
    }
    setExam((prev) => ({
      ...prev,
      answers: applyAnswerChange(prev.answers, currentQuestion.id, answerIndex),
    }));
  }
  function clearAnswer() {
    if (
      !currentQuestion ||
      exam?.status !== "running" ||
      currentSection?.locked
    )
      return;
    if (sectionalTiming && currentSection?.deadline <= Date.now()) {
      setNow(Date.now());
      return;
    }
    setExam((prev) => ({
      ...prev,
      answers: applyAnswerChange(prev.answers, currentQuestion.id, null),
    }));
  }
  function toggleReview() {
    if (
      !currentQuestion ||
      exam?.status !== "running" ||
      currentSection?.locked
    )
      return;
    if (sectionalTiming && currentSection?.deadline <= Date.now()) {
      setNow(Date.now());
      return;
    }
    setExam((prev) => ({
      ...prev,
      answers: {
        ...prev.answers,
        [currentQuestion.id]: {
          ...prev.answers[currentQuestion.id],
          visited: true,
          marked: !prev.answers[currentQuestion.id].marked,
        },
      },
    }));
  }
  function finishExam(reason = "manual") {
    const submittedAt = Date.now();
    setExam((prev) => {
      if (!prev || prev.status !== "running") return prev;
      return {
        ...prev,
        answers: stopQuestionClock(
          prev.answers,
          prev.currentQuestionId,
          submittedAt,
        ),
        status: "submitted",
        submittedAt,
        finishReason: reason,
      };
    });
    setConfirmSubmit(false);
  }
  function pauseExamAndClose() {
    if (exam?.status === "running") {
      const at = Date.now();
      const paused = {
        ...exam,
        pausedAt: at, // the exam clock is frozen from here until it is resumed
        answers: stopQuestionClock(exam.answers, exam.currentQuestionId, at),
      };
      persistActiveExam(paused);
      setExam(paused);
    }
    onClose?.();
  }

  function closeAndClear(target) {
    clearActiveExam();
    setExam(null);
    onClose?.(target);
  }

  function startReviewFromResult() {
    setReviewOrigin("result");
    setExam((prev) => ({
      ...prev,
      status: "review",
      currentQuestionId: prev.questions[0].id,
    }));
  }

  function changeTimingMode(mode) {
    setTimingMode(mode);
    setSetupError("");
    if (mode !== "overall") setOverallMinutes("");
    if (mode !== "sectional")
      setSections((prev) => prev.map((s) => ({ ...s, durationMinutes: "" })));
  }
  const result = useMemo(() => {
    if (!exam || exam.status !== "submitted") return null;
    const { positiveMarks, negativeMarks } = exam.config;
    const tally = (qs) => {
      let correct = 0,
        incorrect = 0,
        unanswered = 0;
      for (const q of qs) {
        const a = exam.answers[q.id];
        if (!Number.isInteger(a?.answerIndex)) unanswered++;
        else if (a.answerIndex === q.correctAnswerIndex) correct++;
        else incorrect++;
      }
      return {
        total: qs.length,
        correct,
        incorrect,
        unanswered,
        attempted: correct + incorrect,
        score: correct * positiveMarks - incorrect * negativeMarks,
        max: qs.length * positiveMarks,
      };
    };
    const byId = new Map(exam.questions.map((q) => [q.id, q]));
    return {
      ...tally(exam.questions),
      sections: (exam.sections || []).map((section) => ({
        name: section.name,
        ...tally(section.questionIds.map((id) => byId.get(id)).filter(Boolean)),
      })),
    };
  }, [exam]);

  const liveQuestions = useMemo(
    () => new Map(questions.map((q) => [q.id, q])),
    [questions],
  );
  const reviewScore = exam
    ? exam.questions.reduce((total, q) => {
        const a = exam.answers[q.id];
        if (!Number.isInteger(a?.answerIndex)) return total;
        return (
          total +
          (a.answerIndex === q.correctAnswerIndex
            ? exam.config.positiveMarks
            : -exam.config.negativeMarks)
        );
      }, 0)
    : 0;

  const paperLabel = exam
    ? paperTitle(papers.find((p) => p.id === exam.paperId)) || exam.paperId
    : paperTitle(selectedPaper) || "Exam setup";
  const answeredCount = exam
    ? Object.values(exam.answers).filter((a) => Number.isInteger(a.answerIndex))
        .length
    : 0;
  const markedCount = exam
    ? Object.values(exam.answers).filter((a) => a.marked).length
    : 0;
  const notVisitedCount = exam
    ? Object.values(exam.answers).filter((a) => !a.visited).length
    : 0;
  const currentAnswer = currentQuestion
    ? exam.answers[currentQuestion.id] || {}
    : {};
  // Bilingual papers: the question is shown in the exam's current language (switchable while it runs)
  const examLang = exam?.language || "en";
  // the switch is offered only while the current question exists in both languages
  const examBilingual = Boolean(
    exam &&
    currentQuestion &&
    isBilingual(exam.questions) &&
    hasTranslation(currentQuestion),
  );
  const displayQuestion = currentQuestion
    ? localizeQuestion(currentQuestion, examLang)
    : null;
  const currentStarred = currentQuestion
    ? Boolean(liveQuestions.get(currentQuestion.id)?.starred)
    : false;
  // the note lives on the question in the bank, so read the live copy (the exam holds a snapshot)
  const currentNote = currentQuestion
    ? (liveQuestions.get(currentQuestion.id)?.notes ??
      currentQuestion.notes ??
      "")
    : "";
  const openNote = () => {
    setNoteDraft(currentNote);
    setNoteOpen(true);
  };
  const saveNote = async () => {
    if (!currentQuestion || noteSaving) return;
    setNoteSaving(true);
    try {
      await onSaveNote(
        liveQuestions.get(currentQuestion.id) || currentQuestion,
        noteDraft,
      );
      setNoteOpen(false);
    } catch {
      /* keep the dialog open so the text is not lost */
    } finally {
      setNoteSaving(false);
    }
  };
  const confirmNoteClose = useUnsavedGuard(noteOpen && !noteSaving && noteDraft !== currentNote, {
    title: "Discard this note?",
    message: "The note you typed has not been saved.",
    cancelLabel: "Keep writing",
  });
  const closeNote = async () => {
    if (await confirmNoteClose()) setNoteOpen(false);
  };
  const changeLanguage = (code) =>
    setExam((prev) => (prev ? { ...prev, language: code } : prev));
  const controlsLocked = Boolean(
    currentSection?.locked || currentSectionExpired,
  );
  const timerValue = reviewMode
    ? null
    : sectionalTiming
      ? sectionRemaining
      : overallRemaining;
  const timerUrgent =
    timerValue !== null && timerValue < (sectionalTiming ? 120 : 300);

  const requestExit = async () => {
    if (exam?.status === "running") {
      const ok = await confirmDialog({
        title: "Exit the exam?",
        message:
          "Your answers are saved and you can resume from the Papers page.",
        confirmLabel: "Exit and resume later",
      });
      if (!ok) return;
    }
    pauseExamAndClose();
  };

  const leaveReview = () => {
    if (reviewOrigin === "result") {
      setExam((prev) => ({ ...prev, status: "submitted" }));
    } else {
      onClose?.();
    }
  };

  // Live counts for the section currently shown in the palette.
  const sectionCounts = (() => {
    const counts = {
      answered: 0,
      notAnswered: 0,
      notVisited: 0,
      marked: 0,
      answeredMarked: 0,
      correct: 0,
      incorrect: 0,
      unanswered: 0,
    };
    if (!exam) return counts;
    const byId = new Map(exam.questions.map((q) => [q.id, q]));
    for (const id of currentSectionQuestionIds) {
      const answer = exam.answers[id];
      const status = statusOf(answer);
      if (status === "answered") counts.answered++;
      else if (status === "not-answered") counts.notAnswered++;
      else if (status === "not-visited") counts.notVisited++;
      else if (status === "marked") counts.marked++;
      else counts.answeredMarked++;
      if (answer?.marked) counts.reviewMarked = (counts.reviewMarked || 0) + 1;
      const q = byId.get(id);
      if (!Number.isInteger(answer?.answerIndex)) counts.unanswered++;
      else if (q && answer.answerIndex === q.correctAnswerIndex)
        counts.correct++;
      else counts.incorrect++;
    }
    counts.reviewMarked = counts.reviewMarked || 0;
    return counts;
  })();

  const palette = exam && (
    <aside
      className={`ex-palette ${paletteOpen ? "is-open" : ""}`}
      aria-label="Question palette"
    >
      <ul className="ex-legend">
        {reviewMode ? (
          <>
            <li>
              <i className="pal pal-right">{sectionCounts.correct}</i>
              <span>Correct</span>
            </li>
            <li>
              <i className="pal pal-wrong">{sectionCounts.incorrect}</i>
              <span>Incorrect</span>
            </li>
            <li>
              <i className="pal pal-skipped">{sectionCounts.unanswered}</i>
              <span>Unanswered</span>
            </li>
            <li>
              <i className="pal pal-review-marked">
                {sectionCounts.reviewMarked}
              </i>
              <span>Marked</span>
            </li>
          </>
        ) : (
          <>
            <li>
              <i className="pal pal-answered">{sectionCounts.answered}</i>
              <span>Answered</span>
            </li>
            <li>
              <i className="pal pal-not-answered">
                {sectionCounts.notAnswered}
              </i>
              <span>Not answered</span>
            </li>
            <li>
              <i className="pal pal-not-visited">{sectionCounts.notVisited}</i>
              <span>Not visited</span>
            </li>
            <li>
              <i className="pal pal-marked">{sectionCounts.marked}</i>
              <span>Marked</span>
            </li>
            <li>
              <i className="pal pal-answered-marked">
                {sectionCounts.answeredMarked}
              </i>
              <span>Answered &amp; marked</span>
            </li>
          </>
        )}
      </ul>

      <div className="ex-palette-head">
        {/* <h3>Question palette</h3> */}
        <h3>{currentSection?.name || "Question palette"}</h3>
        <button
          type="button"
          className="icon-btn ex-palette-close"
          onClick={() => setPaletteOpen(false)}
          aria-label="Close palette"
        >
          <X size={18} />
        </button>
      </div>
      <div className="ex-palette-grid" ref={paletteGridRef}>
        {exam.questions
          .map((q, index) => ({ q, globalIndex: index }))
          .filter(
            ({ q }) => (sectionByQuestion[q.id] ?? 0) === currentSectionIndex,
          )
          .map(({ q, globalIndex }, sectionQuestionIndex) => {
            const status = statusOf(exam.answers[q.id]);
            const locked = exam.sections[currentSectionIndex]?.locked;
            const review = reviewMode
              ? !Number.isInteger(exam.answers[q.id]?.answerIndex)
                ? "pal-skipped"
                : exam.answers[q.id].answerIndex === q.correctAnswerIndex
                  ? "pal-right"
                  : "pal-wrong"
              : "";

            // Use `sectionQuestionIndex + 1` for 1-based numbering per section,
            // or `globalIndex + 1` to keep continuous numbering across the whole exam.
            const displayNumber = globalIndex + 1;

            return (
              <button
                key={q.id}
                type="button"
                data-palette-index={globalIndex}
                disabled={!reviewMode && locked}
                title={`${q.subject || "General"} · ${status.replace("-", " ")}`}
                aria-label={`Question ${displayNumber}, ${status.replace("-", " ")}`}
                aria-current={q.id === currentQuestion?.id ? "true" : undefined}
                className={`pal pal-${status} ${review} ${q.id === currentQuestion?.id ? "is-current" : ""}`}
                onClick={() => {
                  navigateTo(q.id);
                  setPaletteOpen(false);
                }}
              >
                {displayNumber}
              </button>
            );
          })}
      </div>
      {!reviewMode && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setConfirmSubmit(true)}
        >
          Submit
        </button>
      )}
    </aside>
  );

  return (
    <div
      className="exam-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Exam simulation"
    >
      <div className="exam-shell">
        <header className="ex-header">
          <div className="ex-title">
            <span className="ex-badge">
              {reviewMode
                ? "Review"
                : exam?.status === "submitted"
                  ? "Result"
                  : exam
                    ? "Exam"
                    : "Setup"}
            </span>
            <h2 title={paperLabel}>{paperLabel}</h2>
          </div>
          <div className="ex-header-right">
            {exam && (exam.status === "running" || reviewMode) && (
              <>
                {examBilingual && (
                  <Segmented
                    label="Question language"
                    value={examLang}
                    onChange={changeLanguage}
                    options={["en", "gu"].map((code) => ({
                      value: code,
                      label: LANGUAGES[code].native,
                    }))}
                  />
                )}
                {!reviewMode && (
                  <div
                    className={`ex-timer ${timerUrgent ? "is-urgent" : ""}`}
                    role="timer"
                    aria-label="Time remaining"
                  >
                    {timerValue === null ? (
                      <AlarmClockOff size={16} />
                    ) : (
                      <>
                        <Clock3 size={16} />{" "}
                        <strong>{formatClock(timerValue)}</strong>
                      </>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  className="btn ex-palette-toggle"
                  onClick={() => setPaletteOpen(true)}
                >
                  Palette
                </button>
              </>
            )}
            {exam?.status !== "submitted" && (
              <button
                type="button"
                className="btn btn-quiet"
                onClick={
                  reviewMode ? leaveReview : exam ? requestExit : onClose
                }
                aria-label={exam && !reviewMode ? "Exit exam" : "Close"}
              >
                {exam && !reviewMode ? "Exit" : "Close"}{" "}
                <SquareArrowRightExit size={16} />
              </button>
            )}
          </div>
        </header>

        {!exam && (
          <div className="ex-setup">
            <div className="ex-setup-main">
              <div className="ex-card">
                <h3>Questions</h3>
                <Field label="Choose a paper">
                  {(id) => (
                    <select
                      id={id}
                      value={paperId}
                      onChange={(e) => setPaperId(e.target.value)}
                    >
                      <option value={CUSTOM_ID}>Custom exam — mix papers &amp; topics</option>
                      {paperIds.map((id2) => (
                        <option key={id2} value={id2}>
                          {paperTitle(papers.find((p) => p.id === id2)) || id2}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                {isCustom && (
                  <>
                    <ScopePicker
                      papers={paperIds.map((id2) => papers.find((p) => p.id === id2) || { id: id2 })}
                      questions={questions}
                      paperIds={scopePapers}
                      setPaperIds={setScopePapers}
                      picked={picked}
                      setPicked={setPicked}
                    />
                    <Field label="Number of questions" hint="Blank = all. A smaller number picks at random.">
                      {(id) => (
                        <input id={id} type="number" min="1" inputMode="numeric" value={limit}
                          onChange={(e) => setLimit(asMinutes(e.target.value))} />
                      )}
                    </Field>
                  </>
                )}
                {excludedCount > 0 && (
                  <div className="callout callout-warn">
                    <AlertTriangle size={16} />
                    <div>
                      {excludedCount} question
                      {excludedCount === 1 ? " is" : "s are"} left out because{" "}
                      {excludedCount === 1 ? "it needs" : "they need"} review.{" "}
                      {onFixQuestions && !isCustom && (
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => onFixQuestions(paperId)}
                        >
                          Review them
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {paperBilingual && (
                <div className="ex-card">
                  <h3>Language</h3>
                  <Segmented
                    label="Default question language"
                    value={language}
                    onChange={setLanguage}
                    options={paperLangs.map((code) => ({
                      value: code,
                      label: LANGUAGES[code].native,
                    }))}
                  />
                  <p className="muted small">
                    This paper is available in{" "}
                    {paperLangs.map((c) => LANGUAGES[c].label).join(" and ")}.
                    You can switch language at any time during the exam.
                  </p>
                </div>
              )}

              {(new Set(paperQuestions.map((q) => q.subject || "General")).size > 1) && (
                <div className="ex-card">
                  <details open={Object.keys(groups).length > 0 || undefined}>
                    <summary><strong>Group subjects into parts</strong> (optional)</summary>
                    <p className="muted small">Subjects in the same part form one section with one timer.</p>
                    {[...new Set(paperQuestions.map((q) => q.subject || "General"))].sort().map((subject) => (
                      <div className="ex-section-row" key={subject}>
                        <strong>{subject}</strong>
                        <select aria-label={`Part for ${subject}`} value={groups[subject] || ""}
                          onChange={(e) => {
                            const { [subject]: _old, ...rest } = groups;
                            setGroups(e.target.value ? { ...rest, [subject]: e.target.value } : rest);
                            setSetupError("");
                          }}>
                          <option value="">Own section</option>
                          {PARTS.map((part) => <option key={part}>{part}</option>)}
                        </select>
                      </div>
                    ))}
                  </details>
                </div>
              )}

              <div className="ex-card">
                <h3>Timing</h3>
                <Segmented
                  label="Timer type"
                  value={timingMode}
                  onChange={changeTimingMode}
                  options={[
                    { value: "none", label: "No timer" },
                    { value: "overall", label: "Overall timer" },
                    { value: "sectional", label: "Per-section timers" },
                  ]}
                />
                {timingMode === "overall" && (
                  <Field
                    label="Total duration (minutes)"
                    hint="The exam is submitted automatically when time runs out."
                  >
                    {(id) => (
                      <input
                        id={id}
                        type="number"
                        min="1"
                        max="1440"
                        inputMode="numeric"
                        value={overallMinutes}
                        onChange={(e) =>
                          setOverallMinutes(asMinutes(e.target.value))
                        }
                      />
                    )}
                  </Field>
                )}
                {timingMode === "sectional" && (
                  <>
                    <p className="muted small">
                      Sections run one after another and lock when their time
                      ends. You cannot go back to a finished section.
                      {setupHasAllSectionTimes && (
                        <>
                          {" "}
                          Total: <strong>{setupSectionTotalMinutes} min</strong>
                          .
                        </>
                      )}
                    </p>
                    <div className="ex-sections">
                      {sections.map((section, index) => (
                        <div className="ex-section-row" key={section.name}>
                          <div>
                            <strong>{section.name}</strong>
                            <small>
                              {section.questionIds.length} questions
                            </small>
                          </div>
                          <input
                            type="number"
                            min="1"
                            max="1440"
                            inputMode="numeric"
                            placeholder="Minutes"
                            aria-label={`${section.name} time limit in minutes`}
                            value={section.durationMinutes}
                            onChange={(e) =>
                              setSections((prev) =>
                                prev.map((s, i) =>
                                  i === index
                                    ? {
                                        ...s,
                                        durationMinutes: asMinutes(
                                          e.target.value,
                                        ),
                                      }
                                    : s,
                                ),
                              )
                            }
                          />
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {timingMode !== "sectional" && sections.length > 1 && (
                  <Field label="Moving between sections">
                    {(id) => (
                      <select
                        id={id}
                        value={navigation}
                        onChange={(e) => setNavigation(e.target.value)}
                      >
                        <option value="free">Free — jump to any section</option>
                        <option value="sequential">
                          Adjacent sections only
                        </option>
                      </select>
                    )}
                  </Field>
                )}
              </div>

              <div className="ex-card">
                <h3>Marking</h3>
                <div className="form-row">
                  <Field label="Marks for a correct answer">
                    {(id) => (
                      <input
                        id={id}
                        type="number"
                        min="0"
                        step="any"
                        inputMode="decimal"
                        value={positive}
                        onChange={(e) => setPositive(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Penalty for a wrong answer">
                    {(id) => (
                      <input
                        id={id}
                        type="number"
                        min="0"
                        step="any"
                        inputMode="decimal"
                        value={negative}
                        onChange={(e) => setNegative(e.target.value)}
                      />
                    )}
                  </Field>
                </div>
                <p className="muted small">
                  {isCustom
                    ? (marksKey.includes(",") ? "The chosen papers use different marking. These values apply to every question. " : "These values apply to every question. ")
                    : paperMarking.isDefault
                    ? "This paper has no marking scheme, so the default is used: "
                    : "The source paper used "}
                  {!isCustom && <>+{formatMarks(paperMarking.positive)} / −
                  {formatMarks(paperMarking.negative)}.</>}
                </p>
              </div>
            </div>

            <aside className="ex-setup-side">
              <div className="ex-card ex-summary">
                <h3>Your exam</h3>
                <dl>
                  <div>
                    <dt>Questions</dt>
                    <dd>{paperQuestions.length}</dd>
                  </div>
                  <div>
                    <dt>Sections</dt>
                    <dd>{sections.length || "—"}</dd>
                  </div>
                  <div>
                    <dt>Time</dt>
                    <dd>
                      {timingMode === "sectional" && setupHasAllSectionTimes
                        ? `${setupSectionTotalMinutes} min`
                        : timingMode === "overall" && overallMinutes
                          ? `${overallMinutes} min`
                          : "Untimed"}
                    </dd>
                  </div>
                  <div>
                    <dt>Marking</dt>
                    <dd>
                      +{positive || 0} / −{negative || 0}
                    </dd>
                  </div>
                  {paperBilingual && (
                    <div>
                      <dt>Language</dt>
                      <dd>{LANGUAGES[language]?.native}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Maximum</dt>
                    <dd>
                      {formatMarks(
                        (Number(positive) || 0) * paperQuestions.length,
                      )}
                    </dd>
                  </div>
                </dl>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={saveDefaults}
                    onChange={(e) => setSaveDefaults(e.target.checked)}
                  />
                  <span>Remember these settings</span>
                </label>
                {setupError && (
                  <p className="field-error" role="alert">
                    <AlertTriangle size={14} /> {setupError}
                  </p>
                )}
                {!paperQuestions.length && (
                  <p className="field-error" role="alert">
                    <AlertTriangle size={14} /> There are no exam-ready
                    questions in this selection.
                  </p>
                )}
                <button
                  type="button"
                  className="btn btn-primary btn-lg"
                  disabled={!paperQuestions.length}
                  onClick={startExam}
                >
                  <Play size={16} /> Start exam
                </button>
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={onClose}
                >
                  Cancel
                </button>
              </div>
            </aside>
          </div>
        )}

        {(exam?.status === "running" || reviewMode) && currentQuestion && (
          <div className={`ex-body ${reviewMode ? "is-review" : ""}`}>
            <main className="ex-main">
              {reviewMode && (
                <div className="ex-review-banner">
                  <strong>Review</strong>
                  <span>
                    Score{" "}
                    {formatMarks(
                      reviewAttempt?.score ??
                        reviewAttempt?.scoreAtSubmission ??
                        reviewScore,
                    )}{" "}
                    /{" "}
                    {formatMarks(
                      reviewAttempt?.maximumMarks ??
                        exam.questions.length * exam.config.positiveMarks,
                    )}{" "}
                    · {formatDateTime(exam.submittedAt)} ·{" "}
                    {formatClock(
                      Math.round((exam.submittedAt - exam.startedAt) / 1000),
                    )}{" "}
                    taken
                  </span>
                </div>
              )}
              {exam.sections.length > 1 && (
                <nav className="ex-sections-tabs" aria-label="Exam sections">
                  {exam.sections.map((section, index) => (
                    <button
                      type="button"
                      key={section.name}
                      aria-current={
                        index === currentSectionIndex ? "page" : undefined
                      }
                      className={`ex-tab ${index === currentSectionIndex ? "is-active" : ""} ${section.locked ? "is-locked" : ""}`}
                      disabled={
                        !reviewMode && (sectionalTiming || section.locked)
                      }
                      onClick={() => {
                        const qid = section.questionIds[0];
                        if (qid && !section.locked) navigateTo(qid);
                      }}
                    >
                      {section.name} ({section.questionIds.length})
                      {section.locked && " · locked"}
                    </button>
                  ))}
                </nav>
              )}
              {currentSection?.locked && (
                <div className="callout callout-warn">
                  <AlertTriangle size={16} /> This section has ended and is
                  locked. Your answers are kept.
                </div>
              )}

              <article className="ex-question" aria-live="polite">
                <div className="ex-qhead">
                  <strong>
                    Question {currentQuestionIndex + 1}
                    <span className="muted"> of {exam.questions.length}</span>
                  </strong>
                  <span className="ex-qmarks">
                    +{formatMarks(exam.config.positiveMarks)}
                    {exam.config.negativeMarks
                      ? ` / −${formatMarks(exam.config.negativeMarks)}`
                      : ""}
                  </span>
                </div>
                <QuestionStem question={displayQuestion} />
                <OptionList
                  question={displayQuestion}
                  selectedIndex={
                    Number.isInteger(currentAnswer.answerIndex)
                      ? currentAnswer.answerIndex
                      : null
                  }
                  reveal={reviewMode}
                  disabled={controlsLocked}
                  onSelect={reviewMode ? undefined : updateAnswer}
                />
              </article>

              {reviewMode &&
                (() => {
                  const selectedIndex = currentAnswer.answerIndex;
                  const correctIndex = currentQuestion.correctAnswerIndex;
                  const hasKey = Number.isInteger(correctIndex);
                  const answered = Number.isInteger(selectedIndex);
                  const isCorrect =
                    answered && hasKey && selectedIndex === correctIndex;
                  return (
                    <div className="ex-review-details">
                      <div
                        className={`ex-verdict ${!answered ? "is-skipped" : isCorrect ? "is-right" : "is-wrong"}`}
                      >
                        <strong>
                          {!answered
                            ? "Not answered"
                            : isCorrect
                              ? "Correct"
                              : "Incorrect"}
                        </strong>
                        <span>
                          {hasKey
                            ? !isCorrect &&
                              `Correct option: ${LABELS[correctIndex]}`
                            : "The answer key is no longer available"}
                        </span>
                        {currentAnswer.marked && (
                          <Flag
                            size={16}
                            fill="currentColor"
                            style={{ marginLeft: "auto" }}
                          />
                        )}
                      </div>
                      <dl className="ex-metrics">
                        <div>
                          <dt>Time spent</dt>
                          <dd>
                            {formatClock(
                              Math.round(
                                (currentAnswer.timeSpentMs || 0) / 1000,
                              ),
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt>Visits</dt>
                          <dd>{currentAnswer.visitCount || 0}</dd>
                        </div>
                        <div>
                          <dt>Answer changes</dt>
                          <dd>{currentAnswer.answerChangeCount || 0}</dd>
                        </div>
                        <div>
                          <dt>Marked</dt>
                          <dd>{currentAnswer.marked ? "Yes" : "No"}</dd>
                        </div>
                      </dl>
                      {currentAnswer.answerChanges?.length > 0 && (
                        <details className="disclosure">
                          <summary>Answer change history</summary>
                          <ol className="ex-changes">
                            {currentAnswer.answerChanges.map((change, i) => (
                              <li key={`${change.at || i}-${i}`}>
                                {change.from === null
                                  ? "No answer"
                                  : LABELS[change.from]}{" "}
                                →{" "}
                                {change.to === null
                                  ? "Cleared"
                                  : LABELS[change.to]}
                                {change.at
                                  ? ` · ${new Date(change.at).toLocaleTimeString()}`
                                  : ""}
                              </li>
                            ))}
                          </ol>
                        </details>
                      )}
                      <Explanation
                        question={{ ...displayQuestion, notes: currentNote }}
                      />
                    </div>
                  );
                })()}

              <div className="ex-actions">
                {reviewMode && onToggleStar && (
                  <button
                    type="button"
                    className={`btn icon-btn ${currentStarred ? "btn-active is-on" : ""}`}
                    aria-pressed={currentStarred}
                    onClick={() =>
                      onToggleStar(
                        liveQuestions.get(currentQuestion.id) ||
                          currentQuestion,
                      )
                    }
                  >
                    <Star size={15} />{" "}
                    {/* {currentStarred ? "Starred" : "Star question"} */}
                  </button>
                )}
                {reviewMode && onSaveNote && currentQuestion && (
                  <>
                    <button
                      type="button"
                      className={`btn ${currentNote ? "btn-active" : ""}`}
                      onClick={openNote}
                    >
                      <Pencil size={15} />{" "}
                      {currentNote ? "Edit note" : "Add note"}
                    </button>
                    {noteOpen && (
                      <Modal
                        size="md"
                        title={`Note · Question ${currentQuestion.questionNumber}`}
                        onClose={closeNote}
                        dismissible={!noteSaving}
                        footer={
                          <>
                            <button
                              type="button"
                              className="btn"
                              onClick={closeNote}
                              disabled={noteSaving}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="btn btn-primary"
                              onClick={saveNote}
                              disabled={noteSaving}
                            >
                              {noteSaving ? "Saving…" : "Save note"}
                            </button>
                          </>
                        }
                      >
                        <NotesPreview value={noteDraft} />
                        <Field
                          label="Explanation / note"
                          hint="Shown in exam review and in the question bank."
                        >
                          {(id) => (
                            <textarea
                              id={id}
                              rows={4}
                              data-autofocus
                              value={noteDraft}
                              onChange={(e) => setNoteDraft(e.target.value)}
                              placeholder="Why the answer is correct, a shortcut, or a reminder…"
                            />
                          )}
                        </Field>
                      </Modal>
                    )}
                  </>
                )}
                {!reviewMode && (
                  <>
                    <button
                      type="button"
                      className={`btn ${currentAnswer.marked ? "btn-active" : ""}`}
                      disabled={controlsLocked}
                      onClick={toggleReview}
                      aria-pressed={Boolean(currentAnswer.marked)}
                    >
                      <Flag
                        size={15}
                        fill={`${currentAnswer.marked ? "currentColor" : "var(--bg)"} `}
                      />
                      {currentAnswer.marked ? "Unmark" : "Mark for review"}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={controlsLocked}
                      onClick={clearAnswer}
                    >
                      Clear
                    </button>
                  </>
                )}
                <span className="ex-spacer" />
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    previousQuestionId && navigateTo(previousQuestionId)
                  }
                  disabled={
                    !previousQuestionId || (!reviewMode && controlsLocked)
                  }
                >
                  <ChevronLeft size={16} /> Previous
                </button>
                {!nextQuestionId ? (
                  reviewMode ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={leaveReview}
                    >
                      {reviewOrigin === "result" ? "Back to result" : "Done"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => setConfirmSubmit(true)}
                    >
                      Submit exam
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => nextQuestionId && navigateTo(nextQuestionId)}
                    disabled={!reviewMode && controlsLocked}
                  >
                    {reviewMode ? "Next" : "Save & next"}{" "}
                    <ChevronRight size={16} />
                  </button>
                )}
              </div>
            </main>
            {palette}
            {paletteOpen && (
              <button
                type="button"
                className="ex-scrim"
                aria-label="Close palette"
                onClick={() => setPaletteOpen(false)}
              />
            )}
          </div>
        )}

        {exam?.status === "submitted" && result && (
          <div className="ex-result">
            <div className="ex-result-card">
              <span className="ex-result-icon">
                <Check size={26} />
              </span>
              <h3>Exam submitted</h3>
              <p className="muted">
                {exam.finishReason === "time"
                  ? "The timer ran out, so the exam was submitted automatically."
                  : exam.finishReason === "section-time"
                    ? "The last section’s time ended, so the exam was submitted automatically."
                    : "Your answers have been evaluated."}
              </p>
              <div className="ex-score">
                <strong>{formatMarks(result.score)}</strong>
                <span>/ {formatMarks(result.max)} marks</span>
              </div>
              <div className="stat-row">
                <div className="stat stat-ok">
                  <span className="stat-label">Correct</span>
                  <strong className="stat-value">{result.correct}</strong>
                </div>
                <div className="stat stat-bad">
                  <span className="stat-label">Incorrect</span>
                  <strong className="stat-value">{result.incorrect}</strong>
                </div>
                <div className="stat">
                  <span className="stat-label">Unanswered</span>
                  <strong className="stat-value">{result.unanswered}</strong>
                </div>
                <div className="stat">
                  <span className="stat-label">Accuracy</span>
                  <strong className="stat-value">
                    {result.attempted
                      ? `${Math.round((result.correct / result.attempted) * 100)}%`
                      : "—"}
                  </strong>
                </div>
              </div>
              {result.sections.length > 1 && (
                <div className="ex-section-results">
                  <h4>Section-wise performance</h4>
                  <div className="ex-section-table-wrap">
                    <table className="ex-section-table">
                      <thead>
                        <tr>
                          <th scope="col">Section</th>
                          <th scope="col">Score</th>
                          <th scope="col">Correct</th>
                          <th scope="col">Incorrect</th>
                          <th scope="col">Unanswered</th>
                          <th scope="col">Accuracy</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.sections.map((section) => (
                          <tr key={section.name}>
                            <th scope="row">
                              {section.name}
                              <small>{section.total} questions</small>
                            </th>
                            <td>
                              <strong>{formatMarks(section.score)}</strong> /{" "}
                              {formatMarks(section.max)}
                            </td>
                            <td className="is-ok">{section.correct}</td>
                            <td className="is-bad">{section.incorrect}</td>
                            <td>{section.unanswered}</td>
                            <td>
                              {section.attempted
                                ? `${Math.round((section.correct / section.attempted) * 100)}%`
                                : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <th scope="row">Overall</th>
                          <td>
                            <strong>{formatMarks(result.score)}</strong> /{" "}
                            {formatMarks(result.max)}
                          </td>
                          <td className="is-ok">{result.correct}</td>
                          <td className="is-bad">{result.incorrect}</td>
                          <td>{result.unanswered}</td>
                          <td>
                            {result.attempted
                              ? `${Math.round((result.correct / result.attempted) * 100)}%`
                              : "—"}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              )}
              {attemptSaveError && (
                <div className="callout callout-danger" role="alert">
                  <AlertTriangle size={16} /> Could not save this result to your
                  history: {attemptSaveError}. Keep this screen open and reload
                  the app to retry.
                </div>
              )}
              <div className="form-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={startReviewFromResult}
                >
                  Review answers
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => closeAndClear("analytics")}
                >
                  View analytics
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => closeAndClear()}
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        )}

        <Modal
          open={confirmSubmit}
          size="sm"
          title="Submit this exam?"
          onClose={() => setConfirmSubmit(false)}
          footer={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => setConfirmSubmit(false)}
              >
                Keep going
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-autofocus
                onClick={() => finishExam("manual")}
              >
                Submit now
              </button>
            </>
          }
        >
          <p className="confirm-message">
            {exam
              ? `${answeredCount} of ${exam.questions.length} answered`
              : ""}
            {markedCount ? ` · ${markedCount} marked for review` : ""}. You
            can’t change answers after submitting.
          </p>
        </Modal>
      </div>
    </div>
  );
}
