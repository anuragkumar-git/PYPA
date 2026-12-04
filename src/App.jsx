import React, { useEffect, useMemo, useState } from "react";
import JSZip from "jszip";
import ExamExperience from "./ExamExperience.jsx";
import AnalyticsDashboard from "./AnalyticsDashboard.jsx";
import {
  parseTcsIonResponseSheet,
  sanitizeQuestionHtml,
} from "./responseSheetParser";
import {
  db,
  initializeDatabase,
  importQuestionBank,
  saveQuestionWithImages,
  deletePaper,
  getImageBlob,
  addCategory,
} from "./db";
import {
  Download,
  Upload,
  FileJson,
  RotateCcw,
  Shuffle,
  CheckCircle2,
  CircleHelp,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Search,
  AlertTriangle,
  Eye,
  X,
  Menu,
  Plus,
  Tags,
  Save,
  Clock3,
  BarChart3,
} from "lucide-react";
import PaperImport from "./pdfImport/PaperImport.jsx";
import { toPypaQuestionBank } from "./pdfImport/toPypa.js";

const PROGRESS_KEY = "rrb-je-pyq-progress-v1";
const LABELS = ["A", "B", "C", "D"];
const MAX_IMPORT_BYTES = 100 * 1024 * 1024; // CHANGED: prevent unexpectedly huge uploads.
const MAX_QUESTIONS = 20000; // CHANGED: configurable import safety limit.
const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i;

function loadProgress() {
  try {
    const parsed = JSON.parse(localStorage.getItem(PROGRESS_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}
function getState(progress, q) {
  const state = progress[q.id];
  if (!state || typeof state !== "object")
    return { attempts: [], marked: false, note: "" };
  return {
    attempts: Array.isArray(state.attempts)
      ? state.attempts.filter((a) => a && typeof a.correct === "boolean")
      : [],
    marked: Boolean(state.marked),
    note: typeof state.note === "string" ? state.note : "",
  };
}
function shuffleArray(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
function isImagePath(value) {
  return (
    typeof value === "string" &&
    IMAGE_EXTENSIONS.test(value.trim().split(/[?#]/)[0])
  );
}
function normalizePath(value) {
  return String(value || "")
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "");
}
// ---- Bilingual (English + Gujarati) questions written by the answer-key importer ---------------------
// Extra fields: question_guj_text, question_guj_image, question_guj_images[], options_guj_text[4],
// option_guj_image_sources[4], hasGujarati, questionLang. English stays in the normal fields.
const BILINGUAL_MODES = [
  ["en", "English"],
  ["gu", "ગુજરાતી"],
  ["both", "Bilingual"],
];
function gujaratiImagePaths(q) {
  const paths = [
    q?.question_guj_image,
    ...(Array.isArray(q?.question_guj_images) ? q.question_guj_images : []),
    ...(Array.isArray(q?.option_guj_image_sources)
      ? q.option_guj_image_sources
      : []),
    ...(Array.isArray(q?.options_guj_text)
      ? q.options_guj_text.filter(isImagePath)
      : []),
  ];
  return [
    ...new Set(paths.filter((path) => typeof path === "string" && path.trim())),
  ];
}
function hasGujarati(q) {
  return Boolean(
    q &&
    (q.hasGujarati ||
      (typeof q.question_guj_text === "string" && q.question_guj_text.trim()) ||
      q.question_guj_image ||
      (Array.isArray(q.options_guj_text) && q.options_guj_text.some(Boolean))),
  );
}
// Gujarati-language questions (questionLang "gu") already hold Gujarati in the main fields: nothing to switch.
function isBilingual(q) {
  return hasGujarati(q) && q.questionLang !== "gu";
}
// Generate a predictable question ID from the paper ID and question number.
function makeManualQuestionId(paperId, questionNumber) {
  return `${paperId}-Q${String(questionNumber).padStart(3, "0")}`;
}

function getDisplayQuestionNumber(question) {
  return Number.isInteger(question?.sourceQuestionNumber)
    ? question.sourceQuestionNumber
    : question?.questionNumber;
}

// Find the next unused question number in a paper.
function getNextManualQuestionNumber(bank, paperId) {
  const paperQuestions = bank.filter((q) => q.paperId === paperId);

  const usedNumbers = paperQuestions.map((q) => q.questionNumber);

  let nextNumber = Math.max(0, ...usedNumbers) + 1;

  // Protect against an unusual existing question ID collision.
  while (bank.some((q) => q.id === makeManualQuestionId(paperId, nextNumber))) {
    nextNumber++;
  }

  return nextNumber;
}

// Default state for each newly created question.
function createManualQuestionDraft(questionNumber) {
  return {
    questionNumber,
    question: "",
    subject: "",
    topic: "",
    options: ["", "", "", ""],
    correctAnswerIndex: "",
    questionImageFile: null,
    optionImageFiles: {},
    note: "",
    verified: true,
  };
}

// Keep uploaded images inside a question-specific directory.
// This avoids filename collisions between questions.
function makeManualImagePath(questionId, slot, file) {
  const safeId = questionId.replace(/[^a-zA-Z0-9_-]+/g, "-");
  const safeFilename = file.name.replace(/[^a-zA-Z0-9._-]+/g, "-");

  return `images/${safeId}/${slot}-${safeFilename}`;
}

function isPracticeReady(q) {
  const hasQuestionText =
    typeof q.question === "string" && q.question.trim().length > 0;

  const hasQuestionImage =
    (typeof q.questionImage === "string" &&
      q.questionImage.trim().length > 0) ||
    (Array.isArray(q.questionImages) &&
      q.questionImages.some(
        (image) => typeof image === "string" && image.trim().length > 0,
      )) ||
    (Array.isArray(q.comprehensionImages) && q.comprehensionImages.length > 0);

  return (
    q.practiceReady === true &&
    !q.visualReviewNeeded &&
    (hasQuestionText || hasQuestionImage) &&
    Array.isArray(q.options) &&
    q.options.length === 4 &&
    q.options.every((o) => typeof o === "string" && o.trim().length > 0) &&
    Number.isInteger(q.correctAnswerIndex) &&
    q.correctAnswerIndex >= 0 &&
    q.correctAnswerIndex < 4
  );
}
function questionStatus(q, progress) {
  const s = getState(progress, q);
  if (s.marked) return "Review";
  if (s.attempts.some((a) => !a.correct)) return "Has errors";
  if (s.attempts.length) return "Covered";
  if (q.visualReviewNeeded || !isPracticeReady(q)) return "Needs review";
  return "Uncovered";
}
function validateProgressImport(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every(
    (state) =>
      state &&
      typeof state === "object" &&
      (state.attempts === undefined || Array.isArray(state.attempts)) &&
      (state.marked === undefined || typeof state.marked === "boolean") &&
      (state.note === undefined || typeof state.note === "string") &&
      (!Array.isArray(state.attempts) ||
        state.attempts.every(
          (a) =>
            a &&
            typeof a.correct === "boolean" &&
            Number.isInteger(a.answerIndex) &&
            a.answerIndex >= 0 &&
            a.answerIndex < 4,
        )),
  );
}

/**
 * CHANGED: normalize incomplete records instead of silently treating them as practice-ready.
 * Structural identity fields are mandatory; content defects are retained and flagged for review.
 * Duplicate IDs / question numbers and invalid answer indices are rejected separately.
 */
function normalizeQuestion(raw, index, archivePaths = null) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Question at array index ${index} must be an object.`);
  }
  const q = { ...raw };
  const suppliedCorrectAnswer =
    typeof q.correctAnswer === "string" ? q.correctAnswer.trim() : "";
  if (typeof q.id !== "string" || !q.id.trim()) {
    throw new Error(
      `Question at array index ${index} is missing a non-empty id.`,
    );
  }
  if (typeof q.paperId !== "string" || !q.paperId.trim()) {
    throw new Error(`Question "${q.id}" is missing paperId.`);
  }
  if (!Number.isInteger(q.questionNumber) || q.questionNumber < 1) {
    throw new Error(
      `Question "${q.id}" must have a positive integer questionNumber.`,
    );
  }

  // CHANGED: support only four-option MCQs in this version; incomplete options are retained as blanks.
  let options = Array.isArray(q.options) ? [...q.options] : [];
  if (options.length > 4) {
    throw new Error(
      `Question "${q.id}" has ${options.length} options; expected at most four.`,
    );
  }
  options = [...options, ...Array(Math.max(0, 4 - options.length)).fill("")];
  options = options.map((value) => (typeof value === "string" ? value : ""));

  // CHANGED: reject malformed/out-of-range answer indices; derive index only from a matching correctAnswer.
  let answerIndex = q.correctAnswerIndex;
  if (answerIndex === undefined || answerIndex === null || answerIndex === "") {
    const answerText =
      typeof q.correctAnswer === "string" ? q.correctAnswer.trim() : "";
    const matchIndex = answerText
      ? options.findIndex((o) => o.trim() === answerText)
      : -1;
    answerIndex = matchIndex >= 0 ? matchIndex : null;
  } else if (
    !Number.isInteger(answerIndex) ||
    answerIndex < 0 ||
    answerIndex > 3
  ) {
    throw new Error(
      `Question "${q.id}" has an invalid correctAnswerIndex; expected an integer from 0 to 3.`,
    );
  }
  if (answerIndex !== null && answerIndex >= options.length) {
    throw new Error(
      `Question "${q.id}" has a correctAnswerIndex outside its options.`,
    );
  }

  const referencedPaths = [];

  if (typeof q.questionImage === "string" && q.questionImage.trim()) {
    referencedPaths.push(normalizePath(q.questionImage));
  }

  if (Array.isArray(q.questionImages)) {
    q.questionImages.forEach((path) => {
      if (typeof path === "string" && path.trim()) {
        referencedPaths.push(normalizePath(path));
      }
    });
  }
  if (Array.isArray(q.comprehensionImages)) {
    q.comprehensionImages.forEach((path) => {
      if (typeof path === "string" && path.trim()) {
        referencedPaths.push(normalizePath(path));
      }
    });
  }
  options.forEach((o) => {
    if (isImagePath(o)) referencedPaths.push(normalizePath(o));
  });
  if (Array.isArray(q.optionImageSources)) {
    q.optionImageSources.forEach((path) => {
      if (typeof path === "string" && path.trim())
        referencedPaths.push(normalizePath(path));
    });
  }

  if (Array.isArray(q.options_guj_text)) {
    q.options_guj_text = Array.from({ length: 4 }, (_, i) =>
      typeof q.options_guj_text[i] === "string" ? q.options_guj_text[i] : "",
    );
  }
  gujaratiImagePaths(q).forEach((path) =>
    referencedPaths.push(normalizePath(path)),
  );

  // CHANGED: ZIP paths are checked against extracted archive entries before import.
  // A standalone JSON cannot carry image bytes. Under the agreed workflow, image-bearing
  // banks must be ZIPs, so mark every referenced image as missing for JSON-only imports.
  const missingImages =
    archivePaths === null
      ? [] // null means this is an edit operation; the existing image store is not revalidated here.
      : referencedPaths.filter(
          (path) => !/^https?:\/\//i.test(path) && !archivePaths.has(path),
        );
  const hasImageReference = referencedPaths.length > 0;
  const hasQuestionText =
    typeof q.question === "string" && q.question.trim().length > 0;

  const hasQuestionImage =
    (typeof q.questionImage === "string" &&
      q.questionImage.trim().length > 0) ||
    (Array.isArray(q.questionImages) && q.questionImages.length > 0) ||
    (Array.isArray(q.comprehensionImages) && q.comprehensionImages.length > 0);

  const questionMissing = !hasQuestionText && !hasQuestionImage;
  const optionMissing = options.some((o) => !o.trim());
  const invalidAnswerMissing = answerIndex === null;
  const sourceImageMissing = missingImages.length > 0;
  const answerMismatch =
    Number.isInteger(answerIndex) &&
    suppliedCorrectAnswer.length > 0 &&
    typeof options[answerIndex] === "string" &&
    options[answerIndex].trim().length > 0 &&
    !isImagePath(options[answerIndex]) &&
    suppliedCorrectAnswer !== options[answerIndex].trim();

  q.options = options;
  q.correctAnswerIndex = answerIndex;
  q.correctAnswer = Number.isInteger(answerIndex)
    ? options[answerIndex] || ""
    : q.correctAnswer || "";
  q.question = typeof q.question === "string" ? q.question : "";
  q.questionImage =
    typeof q.questionImage === "string" && q.questionImage.trim()
      ? normalizePath(q.questionImage)
      : null;

  const needsReview = Boolean(
    q.visualReviewNeeded ||
    questionMissing ||
    optionMissing ||
    invalidAnswerMissing ||
    sourceImageMissing ||
    answerMismatch ||
    q.practiceReady === false,
  );
  // CHANGED: all content gaps are explicit and retained for the coverage/review screen.
  q.visualReviewNeeded = needsReview;
  q.practiceReady = !needsReview && Number.isInteger(answerIndex);
  q.reviewReasons = [
    ...(questionMissing ? ["Question text is missing"] : []),
    ...(optionMissing ? ["One or more options are missing"] : []),
    ...(invalidAnswerMissing
      ? ["Correct answer is missing or cannot be resolved"]
      : []),
    ...(answerMismatch
      ? ["correctAnswer does not match the selected option"]
      : []),
    ...missingImages.map((path) => `Missing image: ${path}`),
  ];
  return q;
}

function validateAndNormalizeBank(
  rawQuestions,
  existingQuestions = [],
  archivePaths = null,
) {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw new Error(
      "The upload must contain a non-empty JSON array of questions.",
    );
  }
  if (rawQuestions.length > MAX_QUESTIONS) {
    throw new Error(
      `This import exceeds the ${MAX_QUESTIONS.toLocaleString()} question limit.`,
    );
  }
  const existingIds = new Set(existingQuestions.map((q) => q.id));
  const ids = new Set();
  const numberByPaper = new Set();
  const normalized = rawQuestions.map((raw, i) =>
    normalizeQuestion(raw, i, archivePaths),
  );

  for (const q of normalized) {
    if (existingIds.has(q.id) || ids.has(q.id)) {
      throw new Error(
        `Duplicate question id "${q.id}". IDs must be globally unique.`,
      );
    }
    ids.add(q.id);
    const composite = `${q.paperId}\u0000${q.questionNumber}`;
    if (numberByPaper.has(composite)) {
      throw new Error(
        `Duplicate questionNumber ${q.questionNumber} in paper "${q.paperId}".`,
      );
    }
    numberByPaper.add(composite);
  }
  // CHANGED: questionNumber may repeat across different papers; uniqueness is per paperId only.
  return normalized;
}

function App() {
  const [bank, setBank] = useState([]);
  const [progress, setProgress] = useState(loadProgress);
  const [subject, setSubject] = useState("Focus");
  const [paper, setPaper] = useState("All");
  const [topic, setTopic] = useState("All");
  const [mode, setMode] = useState("unseen");
  const [size, setSize] = useState("20");
  const [session, setSession] = useState([]);
  const [idx, setIdx] = useState(0);
  const [selected, setSelected] = useState(null);
  const [checked, setChecked] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [sessionError, setSessionError] = useState("");
  const [completedSession, setCompletedSession] = useState(null);
  const [sessionResults, setSessionResults] = useState({});
  const [noteDraft, setNoteDraft] = useState("");
  const [coveragePaper, setCoveragePaper] = useState("");
  const [coverageStatus, setCoverageStatus] = useState("All");
  const [coverageSearch, setCoverageSearch] = useState("");
  // New: independent filters for the questions in the selected paper.
  const [coverageSubject, setCoverageSubject] = useState("All");
  const [coverageTopic, setCoverageTopic] = useState("All");
  const [coverageOpen, setCoverageOpen] = useState(false);
  // Mobile sidebar starts closed; desktop visibility is controlled by CSS.
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const [editingQuestionId, setEditingQuestionId] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const [dbBusy, setDbBusy] = useState(false);
  const [dbMessage, setDbMessage] = useState("");
  const [imageUrls, setImageUrls] = useState({});
  const [editImagePreviewUrls, setEditImagePreviewUrls] = useState({});
  // Paper metadata is stored separately from questions.
  // This allows a paper with zero questions to appear in coverage.
  const [paperRecords, setPaperRecords] = useState([]);
  const [examOpen, setExamOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [reviewAttempt, setReviewAttempt] = useState(null);

  // Master subject/topic list stored in IndexedDB.
  const [categoryRecords, setCategoryRecords] = useState([]);

  // Add-paper workflow.
  const [manualPaperOpen, setManualPaperOpen] = useState(false);
  const [responseSheetOpen, setResponseSheetOpen] = useState(false);
  const [responseSheetFile, setResponseSheetFile] = useState(null);
  const [responseSheetHtml, setResponseSheetHtml] = useState("");
  const [responseSheetUrl, setResponseSheetUrl] = useState("");
  const [responseSheetSourceLabel, setResponseSheetSourceLabel] = useState("");
  const [expandedQuestionId, setExpandedQuestionId] = useState(null);
  // Which language the review panel / practice view shows for bilingual questions: en | gu | both.
  const [bilingualView, setBilingualView] = useState("en");
  const [marksPaperId, setMarksPaperId] = useState(null);
  const [responseSheetPaperId, setResponseSheetPaperId] = useState("");
  const [responseSheetPreview, setResponseSheetPreview] = useState(null);
  const [responseSheetError, setResponseSheetError] = useState("");
  const [paperForm, setPaperForm] = useState({
    id: "",
    date: "",
    shift: "",
    paperFile: "",
  });

  // Add-question workflow.
  const [manualEntryOpen, setManualEntryOpen] = useState(false);
  const [manualEntryPaperId, setManualEntryPaperId] = useState("");
  const [manualQuestionDraft, setManualQuestionDraft] = useState(null);
  const [manualImagePreviewUrls, setManualImagePreviewUrls] = useState({});

  // Subject/topic manager.
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [subjectNameDraft, setSubjectNameDraft] = useState("");
  const [topicNameDraft, setTopicNameDraft] = useState("");
  const [taxonomySubject, setTaxonomySubject] = useState("");

  // CHANGED: fresh installs start empty; initializeDatabase no longer fetches public/questions.json.
  useEffect(() => {
    let cancelled = false;

    initializeDatabase()
      .then(async (questions) => {
        const [savedPapers, savedCategories] = await Promise.all([
          db.papers.toArray(),
          db.categories.toArray(),
        ]);

        if (cancelled) return;

        setBank(questions);
        setPaperRecords(savedPapers);
        setCategoryRecords(savedCategories);

        // A manually created empty paper may be the only paper in the database.
        setCoveragePaper(questions[0]?.paperId || savedPapers[0]?.id || "");

        setCoverageSubject("All");
        setCoverageTopic("All");
      })
      .catch((error) => {
        if (!cancelled) {
          setLoadError(error.message || "Could not initialize local database.");
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // CHANGED: resolve persisted image Blobs into temporary object URLs after load/reload.
  useEffect(() => {
    let cancelled = false;
    const refs = new Map();
    bank.forEach((q) => {
      if (q.questionImage && !/^https?:\/\//i.test(q.questionImage))
        refs.set(`${q.paperId}::${normalizePath(q.questionImage)}`, {
          path: normalizePath(q.questionImage),
          paperId: q.paperId,
        });
      [...(q.questionImages || []), ...(q.comprehensionImages || [])].forEach(
        (path) => {
          if (path && !/^https?:\/\//i.test(path)) {
            const normalized = normalizePath(path);

            refs.set(`${q.paperId}::${normalized}`, {
              path: normalized,
              paperId: q.paperId,
            });
          }
        },
      );
      (q.options || []).forEach((option) => {
        if (isImagePath(option) && !/^https?:\/\//i.test(option))
          refs.set(`${q.paperId}::${normalizePath(option)}`, {
            path: normalizePath(option),
            paperId: q.paperId,
          });
      });
      (q.optionImageSources || []).forEach((source) => {
        if (source && !/^https?:\/\//i.test(source))
          refs.set(`${q.paperId}::${normalizePath(source)}`, {
            path: normalizePath(source),
            paperId: q.paperId,
          });
      });
      gujaratiImagePaths(q).forEach((source) => {
        if (!/^https?:\/\//i.test(source))
          refs.set(`${q.paperId}::${normalizePath(source)}`, {
            path: normalizePath(source),
            paperId: q.paperId,
          });
      });
    });
    (async () => {
      const next = {};
      for (const [key, ref] of refs) {
        const blob = await getImageBlob(ref.path, ref.paperId);
        if (blob) next[key] = URL.createObjectURL(blob);
      }
      if (cancelled) {
        Object.values(next).forEach(URL.revokeObjectURL);
      } else {
        setImageUrls((previous) => {
          Object.values(previous).forEach(URL.revokeObjectURL);
          return next;
        });
      }
    })().catch((error) =>
      setDbMessage(`Could not load stored images: ${error.message}`),
    );
    return () => {
      cancelled = true;
    };
  }, [bank]);

  // Temporary previews for files selected in the editor; revoke URLs when files change.
  useEffect(() => {
    const next = {};
    const files = [];
    if (editDraft?.questionImageFile) {
      files.push(["question", editDraft.questionImageFile]);
    }
    Object.entries(editDraft?.optionImageFiles || {}).forEach(
      ([index, file]) => {
        if (file) files.push([`option-${index}`, file]);
      },
    );
    files.forEach(([key, file]) => {
      next[key] = URL.createObjectURL(file);
    });
    setEditImagePreviewUrls(next);
    return () => Object.values(next).forEach((url) => URL.revokeObjectURL(url));
  }, [editDraft?.questionImageFile, editDraft?.optionImageFiles]);

  // Temporary image previews for manually added questions.
  useEffect(() => {
    const next = {};

    if (manualQuestionDraft?.questionImageFile) {
      next.question = URL.createObjectURL(
        manualQuestionDraft.questionImageFile,
      );
    }

    Object.entries(manualQuestionDraft?.optionImageFiles || {}).forEach(
      ([index, file]) => {
        if (file) {
          next[`option-${index}`] = URL.createObjectURL(file);
        }
      },
    );

    setManualImagePreviewUrls(next);

    return () => {
      Object.values(next).forEach(URL.revokeObjectURL);
    };
  }, [
    manualQuestionDraft?.questionImageFile,
    manualQuestionDraft?.optionImageFiles,
  ]);

  useEffect(() => {
    try {
      localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
    } catch {
      setImportMessage(
        "Progress could not be saved. Export a backup and check browser storage settings.",
      );
    }
  }, [progress]);

  useEffect(
    () => () => Object.values(imageUrls).forEach(URL.revokeObjectURL),
    [imageUrls],
  );

  // Subjects can come from existing questions or the category manager.
  const subjects = useMemo(
    () =>
      [
        ...new Set([
          ...bank.map((q) => q.subject),
          ...categoryRecords
            .filter((item) => item.type === "subject")
            .map((item) => item.name),
        ]),
      ]
        .filter(Boolean)
        .sort(),
    [bank, categoryRecords],
  );

  // Include empty papers as well as papers containing questions.
  const papers = useMemo(
    () =>
      [
        ...new Set([
          ...bank.map((q) => q.paperId),
          ...paperRecords.map((p) => p.id),
        ]),
      ]
        .filter(Boolean)
        .sort(),
    [bank, paperRecords],
  );

  const availableTopics = useMemo(() => {
    const list = bank.filter(
      (q) =>
        (subject === "All" ||
          (subject === "Focus"
            ? ["Mathematics", "Reasoning", "General Science"].includes(
                q.subject,
              )
            : q.subject === subject)) &&
        (paper === "All" || q.paperId === paper),
    );
    return [...new Set(list.map((q) => q.topic).filter(Boolean))].sort();
  }, [bank, subject, paper]);
  const baseFiltered = useMemo(
    () =>
      bank.filter(
        (q) =>
          (subject === "All" ||
            (subject === "Focus"
              ? ["Mathematics", "Reasoning", "General Science"].includes(
                  q.subject,
                )
              : q.subject === subject)) &&
          (paper === "All" || q.paperId === paper) &&
          (topic === "All" || q.topic === topic),
      ),
    [bank, subject, paper, topic],
  );

  const filtered = useMemo(() => {
    const ready = baseFiltered.filter(isPracticeReady);
    if (mode === "all") {
      const unseen = ready.filter(
        (q) => getState(progress, q).attempts.length === 0,
      );
      return unseen.length ? unseen : ready;
    }
    if (mode === "unseen")
      return ready.filter((q) => getState(progress, q).attempts.length === 0);
    if (mode === "wrong")
      return ready.filter((q) =>
        getState(progress, q).attempts.some((a) => !a.correct),
      );
    return ready.filter((q) => getState(progress, q).marked);
  }, [baseFiltered, progress, mode]);

  const current = session[idx] || null;
  const currentState = current ? getState(progress, current) : null;
  const editTopics = [
    ...new Set([
      ...bank
        .filter((q) => q.subject === editDraft?.subject)
        .map((q) => q.topic),

      ...categoryRecords
        .filter(
          (item) =>
            item.type === "topic" && item.parentId === editDraft?.subject,
        )
        .map((item) => item.name),
    ]),
  ]
    .filter(Boolean)
    .sort();

  // Topics available for the currently selected subject in the new-question form.
  const manualTopicOptions = manualQuestionDraft?.subject
    ? [
        ...new Set([
          ...bank
            .filter((q) => q.subject === manualQuestionDraft.subject)
            .map((q) => q.topic),

          ...categoryRecords
            .filter(
              (item) =>
                item.type === "topic" &&
                item.parentId === manualQuestionDraft.subject,
            )
            .map((item) => item.name),
        ]),
      ]
        .filter(Boolean)
        .sort()
    : [];

  useEffect(() => {
    setNoteDraft(currentState?.note || current?.notes || "");
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function savePaperExamSettings(paperId, examSettings) {
    const existing = await db.papers.get(paperId);
    await db.papers.put({ ...(existing || { id: paperId }), examSettings });
    setPaperRecords(await db.papers.toArray());
  }

  function startSession(forceShuffle = false) {
    setSessionError("");
    setCompletedSession(null);
    const notReadyCount = baseFiltered.filter(
      (q) => !isPracticeReady(q),
    ).length;
    let list = [...filtered];
    if (forceShuffle || mode === "unseen" || mode === "all")
      list = shuffleArray(list);
    list = list.slice(0, Number(size));
    if (!list.length) {
      setSession([]);
      setIdx(0);
      setSelected(null);
      setChecked(false);
      setSessionResults({});
      setSessionError(
        !bank.length
          ? "Upload a JSON question bank or ZIP archive to begin."
          : notReadyCount && !baseFiltered.some(isPracticeReady)
            ? `${notReadyCount} question(s) need review before they can be practised. Open Paper coverage to inspect them.`
            : mode === "wrong"
              ? "No incorrect attempts in this filtered set yet."
              : mode === "review"
                ? "No questions are marked for review in this filtered set."
                : "No questions match these filters. Change a filter or switch practice mode.",
      );
      return;
    }
    setSession(list);
    setIdx(0);
    setSelected(null);
    setChecked(false);
    setSessionResults({});
    if (notReadyCount)
      setSessionError(
        `${notReadyCount} incomplete question(s) were excluded from practice and remain in coverage for review.`,
      );
  }

  function updateQuestionState(q, mutator) {
    if (!q) return;
    setProgress((prev) => ({
      ...prev,
      [q.id]: mutator({
        ...getState(prev, q),
        attempts: [...getState(prev, q).attempts],
      }),
    }));
  }
  function checkAnswer() {
    if (!current || selected === null || checked) return;
    const correct = selected === current.correctAnswerIndex;
    updateQuestionState(current, (s) => ({
      ...s,
      attempts: [
        ...s.attempts,
        {
          answerIndex: selected,
          correct,
          at: new Date().toISOString(),
          // CHANGED: retain the answer key version used for this attempt.
          answerKey: current.correctAnswerIndex,
        },
      ],
    }));
    setSessionResults((prev) => ({
      ...prev,
      [current.id]: { correct, answerIndex: selected },
    }));
    setChecked(true);
  }
  function next() {
    if (idx < session.length - 1) {
      setIdx(idx + 1);
      // CHANGED: Previous/Next revisits retain a prior in-session answer rather than silently creating another attempt.
      const prior = sessionResults[session[idx + 1]?.id];
      setSelected(prior?.answerIndex ?? null);
      setChecked(Boolean(prior));
    } else {
      const answered = Object.values(sessionResults);
      setCompletedSession({
        total: session.length,
        answered: answered.length,
        correct: answered.filter((r) => r.correct).length,
        incorrect: answered.filter((r) => !r.correct).length,
      });
      setSession([]);
      setIdx(0);
      setSelected(null);
      setChecked(false);
      setSessionResults({});
    }
  }
  function previous() {
    if (idx <= 0) return;
    const prior = sessionResults[session[idx - 1]?.id];
    setIdx(idx - 1);
    setSelected(prior?.answerIndex ?? null);
    setChecked(Boolean(prior));
  }
  function toggleMark(q = current) {
    updateQuestionState(q, (s) => ({ ...s, marked: !s.marked }));
  }
  function saveNote(q = current, value = noteDraft) {
    updateQuestionState(q, (s) => ({ ...s, note: value }));
    setImportMessage("Note saved.");
  }

  function exportFile(name, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    // CHANGED: defer URL revocation to avoid racing the browser's download start.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportQuestionBank(scope = "all") {
    if (!bank.length) {
      setDbMessage("There are no questions to export.");
      return;
    }

    const questionsToExport =
      scope === "paper"
        ? bank.filter((q) => q.paperId === coveragePaper)
        : bank;

    if (!questionsToExport.length) {
      setDbMessage("Select a paper containing questions first.");
      return;
    }

    setDbBusy(true);
    setDbMessage("");

    try {
      const zip = new JSZip();
      const exportedQuestions = [];
      const exportedImages = new Map();
      const missingImages = [];

      // Give each paper its own image directory to prevent filename collisions.
      const safeFolderName = (value) =>
        String(value || "paper")
          .trim()
          .replace(/[^a-zA-Z0-9_-]+/g, "-")
          .replace(/^-+|-+$/g, "") || "paper";

      for (const question of questionsToExport) {
        // Prefer the latest saved progress note, including an intentionally cleared note.
        // Fall back to the note already stored on the question object.
        const savedState = progress[question.id];

        const exportedNote =
          savedState && Object.prototype.hasOwnProperty.call(savedState, "note")
            ? getState(progress, question).note
            : question.notes || "";

        const exportedQuestion = {
          ...question,
          notes: exportedNote,
          // copy the Gujarati arrays so rewriting image paths never mutates the live question
          ...(question.question_guj_images
            ? { question_guj_images: [...question.question_guj_images] }
            : {}),
          ...(question.options_guj_text
            ? { options_guj_text: [...question.options_guj_text] }
            : {}),
          ...(question.option_guj_image_sources
            ? {
                option_guj_image_sources: [
                  ...question.option_guj_image_sources,
                ],
              }
            : {}),
        };

        const paperFolder = safeFolderName(question.paperId);

        const imageFields = [
          { field: "questionImage", value: question.questionImage },
          ...(question.questionImages || []).map((value, index) => ({
            field: "questionImages",
            index,
            value,
          })),
          ...(question.comprehensionImages || []).map((value, index) => ({
            field: "comprehensionImages",
            index,
            value,
          })),
          ...(question.options || []).map((value, index) => ({
            field: "options",
            index,
            value: isImagePath(value) ? value : null,
          })),
          ...(question.optionImageSources || []).map((value, index) => ({
            field: "optionImageSources",
            index,
            value,
          })),
          { field: "question_guj_image", value: question.question_guj_image },
          ...(question.question_guj_images || []).map((value, index) => ({
            field: "question_guj_images",
            index,
            value,
          })),
          ...(question.options_guj_text || []).map((value, index) => ({
            field: "options_guj_text",
            index,
            value: isImagePath(value) ? value : null,
          })),
          ...(question.option_guj_image_sources || []).map((value, index) => ({
            field: "option_guj_image_sources",
            index,
            value,
          })),
        ];

        for (const imageRef of imageFields) {
          if (typeof imageRef.value !== "string" || !imageRef.value.trim()) {
            continue;
          }

          const originalPath = normalizePath(imageRef.value);
          if (!isImagePath(originalPath)) continue;

          const imageKey = `${question.paperId}::${originalPath}`;

          // Preserve the same exported path for repeated references to an image.
          let exportedPath = exportedImages.get(imageKey) || null;

          if (!exportedPath) {
            const blob = await getImageBlob(originalPath, question.paperId);

            if (!blob) {
              missingImages.push(`${question.id}: ${originalPath}`);
              continue;
            }

            const filename = originalPath.split("/").pop();
            exportedPath = `images/${paperFolder}/${filename}`;

            // If two source paths in this paper share a filename,
            // retain their relative directories to avoid overwriting.
            const alreadyUsed =
              Object.values(exportedImages).includes(exportedPath);

            if (alreadyUsed) {
              const relativePath = originalPath
                .replace(/^images\//i, "")
                .replace(/^\/+/, "");
              exportedPath = `images/${paperFolder}/${relativePath}`;
            }
            // After determining the path:
            exportedImages.set(imageKey, exportedPath);

            zip.file(exportedPath, blob);
          }

          if (imageRef.field === "questionImage") {
            exportedQuestion.questionImage = exportedPath;
          } else if (imageRef.field === "question_guj_image") {
            exportedQuestion.question_guj_image = exportedPath;
          } else if (imageRef.field === "options") {
            exportedQuestion.options[imageRef.index] = exportedPath;
          } else {
            exportedQuestion[imageRef.field] =
              exportedQuestion[imageRef.field] || [];
            exportedQuestion[imageRef.field][imageRef.index] = exportedPath;
          }

          // If the correct option is image-valued, keep correctAnswer aligned.
          if (
            Number.isInteger(exportedQuestion.correctAnswerIndex) &&
            exportedQuestion.correctAnswerIndex === imageRef.index &&
            imageRef.field === "options"
          ) {
            exportedQuestion.correctAnswer = exportedPath;
          }
        }

        exportedQuestions.push(exportedQuestion);
      }

      if (missingImages.length) {
        const sample = missingImages.slice(0, 8).join("\n");
        const remaining =
          missingImages.length > 8
            ? `\n…and ${missingImages.length - 8} more`
            : "";

        throw new Error(
          `Export cancelled because ${missingImages.length} referenced image(s) are missing:\n${sample}${remaining}`,
        );
      }

      zip.file("questions.json", JSON.stringify(exportedQuestions, null, 2));

      const blob = await zip.generateAsync({
        type: "blob",
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
      });

      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const date = new Date().toISOString().slice(0, 10);
      const filename =
        scope === "paper"
          ? `rrb-je-${safeFolderName(coveragePaper)}-${date}.zip`
          : `rrb-je-question-bank-${date}.zip`;

      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);

      setDbMessage(
        `Exported ${exportedQuestions.length} question(s) from ${
          new Set(exportedQuestions.map((q) => q.paperId)).size
        } paper(s), including ${exportedImages.size} referenced image(s).`,
      );
    } catch (error) {
      setDbMessage(
        `Export failed: ${error.message || "Could not create ZIP."}`,
      );
    } finally {
      setDbBusy(false);
    }
  }

  async function importProgress(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > MAX_IMPORT_BYTES)
        throw new Error("Progress backup is too large.");
      const parsed = JSON.parse(await file.text());
      if (!validateProgressImport(parsed))
        throw new Error("Invalid progress-backup structure.");
      const knownIds = new Set(bank.map((q) => q.id));
      const unknown = Object.keys(parsed).filter((id) => !knownIds.has(id));
      if (unknown.length)
        throw new Error(
          `Backup contains ${unknown.length} question ID(s) not in this bank.`,
        );
      if (
        !window.confirm(
          "Replace current progress with this backup? Export current progress first if needed.",
        )
      )
        return;
      setProgress(parsed);
      setImportMessage("Progress backup imported.");
    } catch (error) {
      setImportMessage(
        `Progress import failed: ${error.message || "Invalid file."}`,
      );
    } finally {
      event.target.value = "";
    }
  }

  async function savePaperToIndexedDB(extractedPaper) {
    setDbBusy(true);
    setDbMessage("");
    try {
      const randomId =
        globalThis.crypto?.randomUUID?.() ||
        `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const paperId = `pdf-${randomId}`;
      const converted = toPypaQuestionBank(extractedPaper, paperId);
      const existing = await db.questions.toArray();
      const archivePaths = new Set(
        converted.imageEntries.map((item) => normalizePath(item.path)),
      );
      const normalized = validateAndNormalizeBank(
        converted.questions,
        existing,
        archivePaths,
      ).map((question) => {
        const flags = question.source?.importFlags || [];
        const flagReasons = flags.map((flag) => `PDF importer: ${flag}`);
        return {
          ...question,
          visualReviewNeeded: Boolean(
            question.visualReviewNeeded || flags.length,
          ),
          practiceReady: Boolean(question.practiceReady && flags.length === 0),
          reviewReasons: [
            ...new Set([...(question.reviewReasons || []), ...flagReasons]),
          ],
        };
      });

      await importQuestionBank(
        normalized,
        converted.imageEntries,
        converted.paperRecord,
      );
      const [updatedQuestions, updatedPapers, updatedCategories] =
        await Promise.all([
          db.questions.orderBy("paperId").toArray(),
          db.papers.toArray(),
          db.categories.toArray(),
        ]);
      setBank(updatedQuestions);
      setPaperRecords(updatedPapers);
      setCategoryRecords(updatedCategories);
      setCoveragePaper(paperId);
      setCoverageStatus("All");
      setCoverageSearch("");
      setCoverageOpen(true);
      const reviewCount = normalized.filter(
        (question) => !isPracticeReady(question),
      ).length;
      setDbMessage(
        `Imported ${normalized.length} PDF question(s). ${reviewCount ? `${reviewCount} need review.` : "All imported questions are practice-ready."}`,
      );
    } catch (error) {
      setDbMessage(
        `PDF import failed: ${error.message || "Unable to import this paper."}`,
      );
      throw error;
    } finally {
      setDbBusy(false);
    }
  }

  async function readImportFile(file) {
    if (file.size > MAX_IMPORT_BYTES)
      throw new Error("Import exceeds the 100 MB upload limit.");
    let rawQuestions;
    let imageEntries = [];
    let archivePaths = null;
    let isZipImport = false;
    let questionsJsonAtRoot = true;

    if (
      /\.zip$/i.test(file.name) ||
      file.type === "application/zip" ||
      file.type === "application/x-zip-compressed"
    ) {
      // CHANGED: ZIP workflow: require one questions.json at archive root; image paths are relative to archive root.
      isZipImport = true;
      const zip = await JSZip.loadAsync(file, { checkCRC32: true });
      const jsonEntries = Object.values(zip.files).filter(
        (entry) =>
          !entry.dir &&
          entry.name.split("/").pop().toLowerCase() === "questions.json",
      );
      if (jsonEntries.length !== 1)
        throw new Error("ZIP must contain exactly one questions.json file.");
      const jsonEntry = jsonEntries[0];
      questionsJsonAtRoot = jsonEntry.name === "questions.json";
      const jsonText = await jsonEntry.async("text");
      rawQuestions = JSON.parse(jsonText);
      archivePaths = new Set();
      let uncompressedTotal = 0;
      for (const entry of Object.values(zip.files)) {
        if (entry.dir) continue;
        // CHANGED: guard against ZIP bombs using JSZip's declared uncompressed entry size.
        const declaredSize = entry._data?.uncompressedSize || 0;
        uncompressedTotal += declaredSize;
        if (uncompressedTotal > MAX_IMPORT_BYTES) {
          throw new Error("ZIP expands beyond the 100 MB uncompressed limit.");
        }
        const path = normalizePath(entry.name);
        // CHANGED: reject path traversal and ignore metadata files.
        if (path.split("/").some((part) => part === ".."))
          throw new Error(`Unsafe path in ZIP: ${entry.name}`);
        if (path.startsWith("__MACOSX/") || path.endsWith(".DS_Store"))
          continue;
        if (IMAGE_EXTENSIONS.test(path)) {
          const rawBlob = await entry.async("blob");
          const extension = path.split(".").pop().toLowerCase();

          const mimeTypes = {
            svg: "image/svg+xml",
            png: "image/png",
            webp: "image/webp",
            gif: "image/gif",
            avif: "image/avif",
            bmp: "image/bmp",
            jpg: "image/jpeg",
            jpeg: "image/jpeg",
          };

          const mime = mimeTypes[extension] || "application/octet-stream";
          const blob = rawBlob.type
            ? rawBlob
            : new Blob([rawBlob], { type: mime });

          imageEntries.push({ path, blob });
          archivePaths.add(path);
        }
      }
    } else {
      // CHANGED: JSON-only uploads contain no image bytes; image references are therefore flagged missing.
      // Under the agreed workflow, image-bearing imports should use ZIP.
      rawQuestions = JSON.parse(await file.text());
      archivePaths = new Set();
    }

    // CHANGED: avoid ambiguous relative paths; archive paths are relative to questions.json at ZIP root.
    if (isZipImport && !questionsJsonAtRoot) {
      throw new Error(
        "Place questions.json at the ZIP root; keep referenced files under image/.",
      );
    }
    const existing = await db.questions.toArray();
    const normalized = validateAndNormalizeBank(
      rawQuestions,
      existing,
      archivePaths,
    );
    return { questions: normalized, imageEntries };
  }

  async function handleImport(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setDbBusy(true);
    setDbMessage("");
    try {
      const { questions, imageEntries } = await readImportFile(file);
      // CHANGED: the DB layer commits questions, papers, and images atomically; failures preserve the old bank.
      await importQuestionBank(questions, imageEntries);
      const updated = await db.questions.orderBy("paperId").toArray();
      const [updatedPapers, updatedCategories] = await Promise.all([
        db.papers.toArray(),
        db.categories.toArray(),
      ]);

      setPaperRecords(updatedPapers);
      setCategoryRecords(updatedCategories);
      setBank(updated);
      setCoveragePaper(questions[0]?.paperId || "");
      setCoverageStatus("All");
      setCoverageSearch("");
      setCoverageOpen(true);
      const reviewCount = questions.filter((q) => !isPracticeReady(q)).length;
      setDbMessage(
        `Imported ${questions.length} question(s) across ${new Set(questions.map((q) => q.paperId)).size} paper(s). ${reviewCount ? `${reviewCount} need review.` : "All imported questions are practice-ready."}`,
      );
    } catch (error) {
      setDbMessage(`Import failed: ${error.message || "Invalid file."}`);
    } finally {
      setDbBusy(false);
      event.target.value = "";
    }
  }

  // Open the question form for an existing paper.
  // Question numbering continues from the highest existing number.
  function startManualQuestionEntry(paperId) {
    if (!paperId) return;

    setCoveragePaper(paperId);
    setCoverageSubject("All");
    setCoverageTopic("All");
    setCoverageStatus("All");
    setCoverageOpen(true);

    setManualEntryPaperId(paperId);
    setManualQuestionDraft(
      createManualQuestionDraft(getNextManualQuestionNumber(bank, paperId)),
    );

    setManualPaperOpen(false);
    setManualEntryOpen(true);

    // Avoid having the edit form and add form open at the same time.
    setEditingQuestionId(null);
    setEditDraft(null);
    // Scroll to the newly opened question form.
    // Wait for React to render it before looking up the target.
    requestAnimationFrame(() => {
      document.getElementById("manual-question-builder")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
  }

  async function handleResponseSheetFileChange(event) {
    const file = event.target.files?.[0] || null;
    setResponseSheetFile(file);
    setResponseSheetPreview(null);
    setResponseSheetHtml("");
    setResponseSheetSourceLabel("");
    setResponseSheetError("");
    if (!file) return;

    try {
      if (file.size > MAX_IMPORT_BYTES) {
        throw new Error("Response sheet exceeds the 100 MB upload limit.");
      }
      if (!/\.html?$/i.test(file.name) && file.type !== "text/html") {
        throw new Error("Choose an HTML response-sheet file (.html or .htm).");
      }
      const html = await file.text();
      const parsed = await parseTcsIonResponseSheet(
        html,
        responseSheetPaperId.trim() || "response-sheet-preview",
      );
      setResponseSheetHtml(html);
      setResponseSheetSourceLabel(file.name);
      setResponseSheetPreview(parsed);
    } catch (error) {
      setResponseSheetError(
        error.message || "Could not read this response sheet.",
      );
    } finally {
      event.target.value = "";
    }
  }

  // Fetch through a configured Worker, then pass the returned HTML to the same parser as file uploads.

  async function handleFetchResponseSheetUrl() {
    const rawUrl = responseSheetUrl.trim();

    if (!rawUrl) {
      setResponseSheetError("Paste the response-sheet URL first.");
      return;
    }

    let parsedUrl;

    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      setResponseSheetError("Enter a valid HTTPS response-sheet URL.");
      return;
    }

    if (
      parsedUrl.protocol !== "https:" ||
      !parsedUrl.pathname.includes("/touchstone/AssessmentQPHTMLMode1/")
    ) {
      setResponseSheetError("Enter a valid Digialm response-sheet URL.");
      return;
    }

    setDbBusy(true);
    setResponseSheetError("");
    setResponseSheetPreview(null);
    setResponseSheetHtml("");

    try {
      // Fetch HTML through our Vercel Function.
      const response = await fetch("/api/fetch-response", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          url: parsedUrl.href,
        }),
      });

      const payload = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          payload.error || `URL fetch failed (${response.status}).`,
        );
      }

      if (typeof payload.html !== "string" || !payload.html.trim()) {
        throw new Error(
          "The URL did not return a readable HTML response sheet.",
        );
      }

      if (new Blob([payload.html]).size > MAX_IMPORT_BYTES) {
        throw new Error("Response sheet exceeds the 100 MB upload limit.");
      }

      const sourceUrl = payload.finalUrl || parsedUrl.href;
      const imageOrigin = `${new URL(sourceUrl).origin}/`;

      // Reuse your existing parser.
      const parsed = await parseTcsIonResponseSheet(
        payload.html,
        responseSheetPaperId.trim() || "response-sheet-preview",
        imageOrigin,
      );

      setResponseSheetHtml(payload.html);
      setResponseSheetFile(null);
      setResponseSheetSourceLabel(sourceUrl);
      setResponseSheetPreview(parsed);
    } catch (error) {
      setResponseSheetError(
        error.message || "Could not fetch the response sheet URL.",
      );
    } finally {
      setDbBusy(false);
    }
  }

  async function handleImportResponseSheet() {
    const paperId = responseSheetPaperId
      .trim()
      .replace(/\s+/g, "-") // Safeguard: converts any remaining spaces to hyphens
      .replace(/^-+|-+$/g, ""); // Removes leading or trailing hyphens;

    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(paperId)) {
      setResponseSheetError(
        "Paper ID must be 1–80 characters, start with a letter or number, and contain only letters, numbers, hyphens, or underscores.",
      );
      return;
    }
    if (!responseSheetHtml) {
      setResponseSheetError(
        "Upload an HTML file or fetch a response-sheet URL first.",
      );
      return;
    }
    if (papers.some((id) => id.toLowerCase() === paperId.toLowerCase())) {
      setResponseSheetError(
        `Paper "${paperId}" already exists. Choose a unique Paper ID.`,
      );
      return;
    }

    setDbBusy(true);
    setResponseSheetError("");
    setDbMessage("");

    try {
      if (new Blob([responseSheetHtml]).size > MAX_IMPORT_BYTES) {
        throw new Error("Response sheet exceeds the 100 MB upload limit.");
      }

      // Parse again with the final paper ID so embedded image paths are paper-scoped.
      const imageOrigin = /^https:\/\//i.test(responseSheetSourceLabel)
        ? `${new URL(responseSheetSourceLabel).origin}/`
        : undefined;
      const parsed = await parseTcsIonResponseSheet(
        responseSheetHtml,
        paperId,
        imageOrigin,
      );
      const existing = await db.questions.toArray();
      const archivePaths = new Set(
        parsed.imageEntries.map((item) => normalizePath(item.path)),
      );
      const normalized = validateAndNormalizeBank(
        parsed.questions,
        existing,
        archivePaths,
      );

      // Keep parser-specific limitations visible; the generic normalizer cannot know
      // whether an image was externally linked or whether a cell mixed text and imagery.
      const issuesByNumber = new Map(
        parsed.questionIssues.map((item) => [
          item.questionNumber,
          item.reasons,
        ]),
      );
      const importQuestions = normalized.map((question) => {
        const parserIssues = issuesByNumber.get(question.questionNumber) || [];
        if (!parserIssues.length) return question;
        return {
          ...question,
          visualReviewNeeded: true,
          practiceReady: false,
          reviewReasons: [
            ...new Set([...(question.reviewReasons || []), ...parserIssues]),
          ],
        };
      });

      // The existing database importer stores question rows and image Blobs together.
      await importQuestionBank(importQuestions, parsed.imageEntries);

      const metadataRecord = {
        id: paperId,
        date: parsed.metadata.date || "",
        shift: parsed.metadata.shift || "",
        paperFile: "",
        questionCount: importQuestions.length,
        createdAt: new Date().toISOString(),
        source: "TCS iON / Digialm response sheet",
        examGroup: parsed.metadata.examGroup || "",
        positiveMarks: parsed.metadata.positiveMarks,
        negativeMarks: parsed.metadata.negativeMarks,
        responseAnalytics: parsed.metadata.responseAnalytics,
      };
      await db.papers.put(metadataRecord);

      const [updatedQuestions, updatedPapers, updatedCategories] =
        await Promise.all([
          db.questions.orderBy("paperId").toArray(),
          db.papers.toArray(),
          db.categories.toArray(),
        ]);

      setBank(updatedQuestions);
      setPaperRecords(updatedPapers);
      setCategoryRecords(updatedCategories);
      setCoveragePaper(paperId);
      setCoverageSubject("All");
      setCoverageTopic("All");
      setCoverageStatus("All");
      setCoverageSearch("");
      setCoverageOpen(true);

      const reviewCount = importQuestions.filter(
        (q) => !isPracticeReady(q),
      ).length;
      const importedImageCount = parsed.imageEntries.length;
      setDbMessage(
        `Imported ${importQuestions.length} question(s) into "${paperId}" with ${importedImageCount} embedded image(s). ${reviewCount ? `${reviewCount} question(s) need review.` : "All questions are practice-ready."}`,
      );
      setResponseSheetOpen(false);
      setResponseSheetFile(null);
      setResponseSheetHtml("");
      setResponseSheetUrl("");
      setResponseSheetSourceLabel("");
      setResponseSheetPreview(null);
      setResponseSheetPaperId("");
    } catch (error) {
      setResponseSheetError(
        error.message || "Could not import the response sheet.",
      );
    } finally {
      setDbBusy(false);
    }
  }

  // Create and persist paper metadata before adding its first question.
  async function handleCreateManualPaper() {
    const paperId = paperForm.id
      .trim()
      .replace(/\s+/g, "-") // Safeguard: converts any remaining spaces to hyphens
      .replace(/^-+|-+$/g, ""); // Removes leading or trailing hyphens;

    if (!paperId) {
      setDbMessage("Enter a paper ID.");
      return;
    }

    // Restrict IDs so generated question IDs and image paths remain predictable.
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(paperId)) {
      setDbMessage(
        "Paper ID must be 1–80 characters, start with a letter or number, and contain only letters, numbers, hyphens, or underscores.",
      );
      return;
    }

    const duplicate = papers.some(
      (id) => id.toLowerCase() === paperId.toLowerCase(),
    );

    if (duplicate) {
      setDbMessage(`Paper "${paperId}" already exists.`);
      return;
    }

    setDbBusy(true);
    setDbMessage("");

    try {
      const record = {
        id: paperId,
        date: paperForm.date || "",
        shift: paperForm.shift.trim(),
        paperFile: paperForm.paperFile.trim(),
        questionCount: 0,
        createdAt: new Date().toISOString(),
      };

      // Persist the paper immediately, even though it has zero questions.
      await db.papers.add(record);

      const updatedPapers = await db.papers.toArray();
      setPaperRecords(updatedPapers);

      setCoveragePaper(paperId);
      setCoverageSubject("All");
      setCoverageTopic("All");
      setCoverageStatus("All");
      setCoverageSearch("");
      setCoverageOpen(true);

      setManualEntryPaperId(paperId);
      setManualQuestionDraft(
        createManualQuestionDraft(getNextManualQuestionNumber(bank, paperId)),
      );

      setManualPaperOpen(false);
      setManualEntryOpen(true);
      // Scroll to the first question form after the paper is created.
      requestAnimationFrame(() => {
        document.getElementById("manual-question-builder")?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      });

      setDbMessage(
        `Paper "${paperId}" created. You can now add its questions.`,
      );
    } catch (error) {
      setDbMessage(error.message || "Could not create the paper.");
    } finally {
      setDbBusy(false);
    }
  }

  // Add a new subject through the category manager.
  // Question forms themselves never allow free-text subject names.
  async function handleAddSubject() {
    if (!subjectNameDraft.trim()) {
      setDbMessage("Enter a subject name.");
      return;
    }

    setDbBusy(true);

    try {
      const result = await addCategory("subject", subjectNameDraft);
      const updatedCategories = await db.categories.toArray();

      setCategoryRecords(updatedCategories);
      setTaxonomySubject(result.category.name);
      setSubjectNameDraft("");

      // Select the new subject in the currently open question form.
      setManualQuestionDraft((previous) =>
        previous
          ? {
              ...previous,
              subject: result.category.name,
              topic: "",
            }
          : previous,
      );

      setDbMessage(
        result.created
          ? `Subject "${result.category.name}" added.`
          : `Subject "${result.category.name}" already exists.`,
      );
    } catch (error) {
      setDbMessage(error.message || "Could not add the subject.");
    } finally {
      setDbBusy(false);
    }
  }

  // Add a topic under exactly one selected subject.
  async function handleAddTopic() {
    if (!taxonomySubject) {
      setDbMessage("Select a subject before adding a topic.");
      return;
    }

    if (!topicNameDraft.trim()) {
      setDbMessage("Enter a topic name.");
      return;
    }

    setDbBusy(true);

    try {
      const result = await addCategory(
        "topic",
        topicNameDraft,
        taxonomySubject,
      );

      const updatedCategories = await db.categories.toArray();
      setCategoryRecords(updatedCategories);
      setTopicNameDraft("");

      // When the manager is opened from a question form,
      // automatically select the newly added topic if it belongs to that subject.
      setManualQuestionDraft((previous) =>
        previous && previous.subject === taxonomySubject
          ? {
              ...previous,
              topic: result.category.name,
            }
          : previous,
      );

      setDbMessage(
        result.created
          ? `Topic "${result.category.name}" added under ${taxonomySubject}.`
          : `Topic "${result.category.name}" already exists under ${taxonomySubject}.`,
      );
    } catch (error) {
      setDbMessage(error.message || "Could not add the topic.");
    } finally {
      setDbBusy(false);
    }
  }

  // Save one question, then prepare the next question automatically.
  async function handleSaveManualQuestion() {
    if (!manualQuestionDraft || !manualEntryPaperId) return;

    const draft = manualQuestionDraft;
    const questionNumber = draft.questionNumber;
    const questionId = makeManualQuestionId(manualEntryPaperId, questionNumber);

    setDbBusy(true);
    setDbMessage("");

    try {
      const paperMeta =
        paperRecords.find((paper) => paper.id === manualEntryPaperId) || {};

      if (!draft.question.trim()) {
        throw new Error("Enter the question text.");
      }

      if (!draft.subject || !subjects.includes(draft.subject)) {
        throw new Error("Select a valid subject.");
      }

      if (draft.topic && !manualTopicOptions.includes(draft.topic)) {
        throw new Error("Select a topic belonging to the selected subject.");
      }

      const answerIndex =
        draft.correctAnswerIndex === ""
          ? null
          : Number(draft.correctAnswerIndex);

      if (
        !Number.isInteger(answerIndex) ||
        answerIndex < 0 ||
        answerIndex > 3
      ) {
        throw new Error("Select the correct answer.");
      }

      const options = [...draft.options].slice(0, 4);
      while (options.length < 4) options.push("");

      const imageEntries = [];

      // Optional question image.
      let questionImage = null;

      if (draft.questionImageFile) {
        const file = draft.questionImageFile;

        if (!isImagePath(file.name)) {
          throw new Error("Select a supported question image file.");
        }

        questionImage = makeManualImagePath(questionId, "question", file);

        imageEntries.push({
          path: questionImage,
          blob: file,
        });
      }

      // Optional image for each answer option.
      for (let i = 0; i < 4; i++) {
        const file = draft.optionImageFiles[i];

        if (!file) continue;

        if (!isImagePath(file.name)) {
          throw new Error(`Select a supported image for option ${LABELS[i]}.`);
        }

        const path = makeManualImagePath(
          questionId,
          `option-${LABELS[i].toLowerCase()}`,
          file,
        );

        // An image option is stored as its image path in the options array.
        options[i] = path;

        imageEntries.push({
          path,
          blob: file,
        });
      }

      if (options.some((option) => !String(option || "").trim())) {
        throw new Error("Enter text or attach an image for all four options.");
      }

      // Check both kinds of uniqueness before saving.
      if (await db.questions.get(questionId)) {
        throw new Error(`Question ID "${questionId}" already exists.`);
      }

      const duplicateNumber = await db.questions
        .where("paperId")
        .equals(manualEntryPaperId)
        .filter((question) => question.questionNumber === questionNumber)
        .first();

      if (duplicateNumber) {
        throw new Error(
          `Question number ${questionNumber} already exists in this paper.`,
        );
      }

      const candidate = {
        id: questionId,
        paperId: manualEntryPaperId,
        paperFile: paperMeta.paperFile || "",
        date: paperMeta.date || "",
        shift: paperMeta.shift || "",
        questionNumber,

        subject: draft.subject,
        topic: draft.topic || "",

        question: draft.question.trim(),
        questionImage,
        questionImageNotRequired: !questionImage,

        options,
        correctAnswerIndex: answerIndex,
        correctAnswer: options[answerIndex],

        answerValidation: draft.verified
          ? "source-key-verified"
          : "source-key-unverified",

        notes: draft.note.trim(),

        visualReviewNeeded: false,
        practiceReady: true,
        reviewReasons: [],
      };

      // The normalizer checks that every referenced image has a corresponding
      // uploaded image entry before marking the question practice-ready.
      const archivePaths = new Set(
        imageEntries.map((item) => normalizePath(item.path)),
      );

      const normalized = normalizeQuestion(candidate, 0, archivePaths);

      if (!isPracticeReady(normalized)) {
        throw new Error(
          normalized.reviewReasons.join("; ") ||
            "The question is incomplete and cannot be saved as practice-ready.",
        );
      }

      // Question data and image Blobs are saved through the existing DB helper.
      await saveQuestionWithImages(normalized, imageEntries);

      const [updatedQuestions, updatedPapers, updatedCategories] =
        await Promise.all([
          db.questions.orderBy("paperId").toArray(),
          db.papers.toArray(),
          db.categories.toArray(),
        ]);

      setBank(updatedQuestions);
      setPaperRecords(updatedPapers);
      setCategoryRecords(updatedCategories);

      setCoveragePaper(manualEntryPaperId);
      setCoverageOpen(true);
      setCoverageStatus("All");
      setCoverageSearch("");

      // Automatically prepare the next sequential question.
      setManualQuestionDraft(
        createManualQuestionDraft(
          getNextManualQuestionNumber(updatedQuestions, manualEntryPaperId),
        ),
      );
      requestAnimationFrame(() => {
        document.getElementById("manual-question-builder")?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      });
      setDbMessage(
        `${questionId} saved. You can add the next question or finish paper entry.`,
      );
    } catch (error) {
      setDbMessage(error.message || "Could not save the question.");
    } finally {
      setDbBusy(false);
    }
  }

  function startEditingQuestion(q) {
    setExpandedQuestionId(null);
    const savedState = getState(progress, q);

    setEditingQuestionId(q.id);
    setEditDraft({
      question: q.question || "",
      questionHtml: q.questionHtml || "",
      subject: q.subject || "",
      topic: q.topic || "",

      options: [...(q.options || ["", "", "", ""])],
      correctAnswerIndex: Number.isInteger(q.correctAnswerIndex)
        ? q.correctAnswerIndex
        : "",

      // Existing image path or a suggested path for a new image.
      questionImagePath:
        q.questionImage || `images/q${q.questionNumber}-question.png`,

      questionImageFile: null,
      questionImageRemoved: false,
      questionImageNotRequired: Boolean(q.questionImageNotRequired),
      optionImageFiles: {},

      // Reuse the existing saved memory trick / explanation note.
      note: savedState.note || q.notes || "",

      verified: false,
    });
  }
  async function saveQuestionEdits(q) {
    if (!editDraft) return;

    const options = [...editDraft.options].slice(0, 4);
    while (options.length < 4) options.push("");

    const answerIndex =
      editDraft.correctAnswerIndex === "" ||
      editDraft.correctAnswerIndex === null
        ? null
        : Number(editDraft.correctAnswerIndex);

    if (
      answerIndex !== null &&
      (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex > 3)
    ) {
      setDbMessage("Correct answer must be A, B, C, or D.");
      return;
    }

    const imageEntries = [];

    // Question image can be added, replaced, removed, or explicitly marked unnecessary.
    let questionImage = editDraft.questionImageRemoved
      ? null
      : q.questionImage || null;
    const questionImagePath = normalizePath(editDraft.questionImagePath);

    if (editDraft.questionImageFile) {
      if (!questionImagePath || !isImagePath(questionImagePath)) {
        setDbMessage(
          "Use a valid image filename, such as images/q12-question.png.",
        );
        return;
      }
      questionImage = questionImagePath;
      imageEntries.push({
        path: questionImagePath,
        blob: editDraft.questionImageFile,
      });
    } else if (editDraft.questionImageNotRequired || !questionImagePath) {
      questionImage = null;
    } else if (questionImage) {
      // A path-only change is allowed, but validation below confirms that the image exists.
      questionImage = questionImagePath;
    }

    // Option image files replace the corresponding option text or image path.
    for (let i = 0; i < 4; i++) {
      const file = editDraft.optionImageFiles[i];
      if (!file) continue;
      const path = normalizePath(options[i]);
      if (!path || !isImagePath(path)) {
        setDbMessage(
          `Option ${LABELS[i]} needs a valid image path, such as images/q${q.questionNumber}-option-${LABELS[i].toLowerCase()}.png.`,
        );
        return;
      }
      imageEntries.push({ path, blob: file });
      options[i] = path;
    }

    const priorReasons = Array.isArray(q.reviewReasons) ? q.reviewReasons : [];
    const oldQuestionImagePath = normalizePath(q.questionImage);
    const questionImageReason = (reason) =>
      /question image|source image contains|visual.*question/i.test(reason) ||
      Boolean(
        oldQuestionImagePath &&
        reason === `Missing image: ${oldQuestionImagePath}`,
      );
    const onlyQuestionImageReviewReasons =
      priorReasons.length > 0 && priorReasons.every(questionImageReason);
    const imageReviewResolved = Boolean(
      editDraft.questionImageNotRequired && onlyQuestionImageReviewReasons,
    );

    const candidate = {
      ...q,
      notes: editDraft.note,
      question: editDraft.question,
      questionHtml: sanitizeQuestionHtml(editDraft.questionHtml),
      subject: editDraft.subject.trim(),
      topic: editDraft.topic.trim(),
      options,
      questionImage,
      questionImageNotRequired: Boolean(
        editDraft.questionImageNotRequired && !questionImage,
      ),
      correctAnswerIndex: answerIndex,
      correctAnswer: Number.isInteger(answerIndex) ? options[answerIndex] : "",
      // Track whether the answer was explicitly verified by the user.
      answerValidation: editDraft.verified
        ? "source-key-verified"
        : "source-key-unverified",
      // A user can resolve image-only review without silently clearing unrelated review flags.
      visualReviewNeeded:
        editDraft.verified || imageReviewResolved
          ? false
          : q.visualReviewNeeded,
      practiceReady:
        editDraft.verified || imageReviewResolved ? true : q.practiceReady,
    };

    // Validate against images already stored for this paper and new uploads.
    const imagePrefix = `${q.paperId}::`;
    const knownImagePaths = new Set(
      Object.keys(imageUrls)
        .filter((key) => key.startsWith(imagePrefix))
        .map((key) => key.slice(imagePrefix.length)),
    );

    imageEntries.forEach((item) => {
      knownImagePaths.add(normalizePath(item.path));
    });

    let normalized;

    try {
      normalized = normalizeQuestion(candidate, 0, knownImagePaths);
    } catch (error) {
      setDbMessage(error.message || "Question validation failed.");
      return;
    }

    // Removing a previously referenced question image is a review event unless the user
    // explicitly confirms that this question does not require an image.
    const removedRequiredImage = Boolean(
      editDraft.questionImageRemoved &&
      !editDraft.questionImageNotRequired &&
      q.questionImage,
    );
    if (removedRequiredImage) {
      normalized.visualReviewNeeded = true;
      normalized.practiceReady = false;
      normalized.reviewReasons = [
        ...(normalized.reviewReasons || []),
        "Question image removed; verify whether an image is required",
      ];
    }

    // Do not allow verification to bypass missing images or incomplete fields.
    if (editDraft.verified && !normalized.practiceReady) {
      setDbMessage(
        `Cannot verify this question yet: ${
          normalized.reviewReasons.join("; ") ||
          "Complete all required fields and resolve missing images."
        }`,
      );
      return;
    }

    setDbBusy(true);
    setDbMessage("");

    try {
      await saveQuestionWithImages(normalized, imageEntries);

      // Persist the note alongside the existing practice history.
      setProgress((previous) => ({
        ...previous,
        [q.id]: {
          ...getState(previous, q),
          note: editDraft.note,
        },
      }));

      const updated = await db.questions.orderBy("paperId").toArray();

      setBank(updated);
      setSession((previous) =>
        previous.map((item) => (item.id === q.id ? normalized : item)),
      );

      setEditingQuestionId(null);
      setEditDraft(null);

      setDbMessage(
        `${q.id} updated. ${
          normalized.practiceReady
            ? "Question is practice-ready."
            : "It remains flagged for review."
        }`,
      );
    } catch (error) {
      setDbMessage(error.message || "Could not save the question.");
    } finally {
      setDbBusy(false);
    }
  }
  async function handleDeletePaper(paperId) {
    const count = bank.filter((q) => q.paperId === paperId).length;
    if (
      !window.confirm(
        `Delete ${paperId} and all ${count} questions? This cannot be undone.`,
      )
    )
      return;
    setDbBusy(true);
    try {
      const deletedIds = new Set(
        bank.filter((q) => q.paperId === paperId).map((q) => q.id),
      );
      await deletePaper(paperId);
      const updated = await db.questions.orderBy("paperId").toArray();
      setPaperRecords(await db.papers.toArray());

      // Close the manual entry form if its paper was deleted.
      if (manualEntryPaperId === paperId) {
        setManualEntryPaperId("");
        setManualQuestionDraft(null);
        setManualEntryOpen(false);
      }
      setBank(updated);
      setProgress((prev) => {
        const next = { ...prev };
        deletedIds.forEach((id) => delete next[id]);
        return next;
      });
      setSession((prev) => prev.filter((q) => q.paperId !== paperId));
      setCoveragePaper((prev) =>
        prev === paperId ? updated[0]?.paperId || "" : prev,
      );
      setDbMessage(
        `${paperId} and its associated questions/images were deleted.`,
      );
    } catch (error) {
      setDbMessage(error.message || "Could not delete paper.");
    } finally {
      setDbBusy(false);
    }
  }

  // Open the inline detail panel for every question, including incomplete/review questions.
  // This deliberately does not start a quiz session or scroll to the quiz area.
  function openCoverageQuestion(q) {
    setSidebarOpen(false);
    setEditingQuestionId(null);
    setEditDraft(null);
    setExpandedQuestionId((current) => (current === q.id ? null : q.id));
  }

  const attemptedQuestions = bank.filter(
    (q) => getState(progress, q).attempts.length > 0,
  );
  const allTries = attemptedQuestions.reduce(
    (n, q) => n + getState(progress, q).attempts.length,
    0,
  );
  const correctTries = attemptedQuestions.reduce(
    (n, q) =>
      n + getState(progress, q).attempts.filter((a) => a.correct).length,
    0,
  );
  const statsByTopic = useMemo(() => {
    const map = {};
    bank.forEach((q) => {
      const key = `${q.subject || "Unclassified"} — ${q.topic || "Unclassified"}`;
      map[key] ||= { total: 0, attempted: 0, wrong: 0, marked: 0 };
      map[key].total++;
      const s = getState(progress, q);
      if (s.attempts.length) map[key].attempted++;
      if (s.attempts.some((a) => !a.correct)) map[key].wrong++;
      if (s.marked) map[key].marked++;
    });
    return Object.entries(map).sort((a, b) => b[1].total - a[1].total);
  }, [bank, progress]);

  // New: subjects available only in the currently selected paper.
  const coverageSubjects = useMemo(
    () =>
      [
        ...new Set(
          bank
            .filter((q) => q.paperId === coveragePaper)
            .map((q) => q.subject)
            .filter(Boolean),
        ),
      ].sort(),
    [bank, coveragePaper],
  );

  // New: topics are limited to the selected subject within the selected paper.
  const coverageTopics = useMemo(
    () =>
      [
        ...new Set(
          bank
            .filter(
              (q) =>
                q.paperId === coveragePaper &&
                (coverageSubject === "All" || q.subject === coverageSubject),
            )
            .map((q) => q.topic)
            .filter(Boolean),
        ),
      ].sort(),
    [bank, coveragePaper, coverageSubject],
  );

  const coverageQuestions = useMemo(
    () =>
      bank
        .filter(
          (q) =>
            q.paperId === coveragePaper &&
            (coverageSubject === "All" || q.subject === coverageSubject) &&
            (coverageTopic === "All" || q.topic === coverageTopic),
        )
        .filter((q) => {
          const state = getState(progress, q);
          const status = questionStatus(q, progress);
          const statusMatch =
            coverageStatus === "All" ||
            (coverageStatus === "Covered" && state.attempts.length > 0) ||
            (coverageStatus === "Uncovered" &&
              state.attempts.length === 0 &&
              isPracticeReady(q)) ||
            (coverageStatus === "Has errors" &&
              state.attempts.some((a) => !a.correct)) ||
            (coverageStatus === "Review" && state.marked) ||
            (coverageStatus === "Needs review" &&
              (!isPracticeReady(q) || q.visualReviewNeeded));
          const search = coverageSearch.trim().toLowerCase();
          const searchMatch =
            !search ||
            `${q.id} ${q.question || ""} ${q.topic || ""} ${q.subject || ""} ${(q.reviewReasons || []).join(" ")}`
              .toLowerCase()
              .includes(search);
          return statusMatch && searchMatch;
        })
        .sort((a, b) => a.questionNumber - b.questionNumber),
    [
      bank,
      coveragePaper,
      coverageSubject,
      coverageTopic,
      coverageStatus,
      coverageSearch,
      progress,
    ],
  );

  const paperStats = useMemo(
    () =>
      papers.map((id) => {
        const qs = bank.filter((q) => q.paperId === id);
        const metadata = paperRecords.find((paper) => paper.id === id);
        const sourceQuestions = qs.filter(
          (q) =>
            q.source?.provider === "TCS iON / Digialm" ||
            q.source?.originalStatus !== undefined ||
            q.source?.originalChosenOptionIndex !== undefined,
        );
        const responseAnalytics =
          metadata?.responseAnalytics ||
          (sourceQuestions.length
            ? sourceQuestions.reduce(
                (stats, question) => {
                  const chosen = question.source?.originalChosenOptionIndex;
                  if (!Number.isInteger(chosen) || chosen < 0 || chosen > 3) {
                    stats.unattempted += 1;
                  } else {
                    stats.attempted += 1;
                    if (
                      !Number.isInteger(question.correctAnswerIndex) ||
                      question.correctAnswerIndex < 0 ||
                      question.correctAnswerIndex > 3
                    ) {
                      stats.notEvaluable += 1;
                    } else if (chosen === question.correctAnswerIndex) {
                      stats.correct += 1;
                    } else {
                      stats.wrong += 1;
                    }
                  }
                  return stats;
                },
                {
                  total: sourceQuestions.length,
                  attempted: 0,
                  correct: 0,
                  wrong: 0,
                  unattempted: 0,
                  notEvaluable: 0,
                },
              )
            : null);
        const positiveMarks = Number.isFinite(metadata?.positiveMarks)
          ? metadata.positiveMarks
          : null;
        const negativeMarks = Number.isFinite(metadata?.negativeMarks)
          ? metadata.negativeMarks
          : null;
        if (responseAnalytics && !metadata?.responseAnalytics) {
          responseAnalytics.positiveMarks = positiveMarks;
          responseAnalytics.negativeMarks = negativeMarks;
          responseAnalytics.scoreAvailable =
            positiveMarks !== null && negativeMarks !== null;
          responseAnalytics.marksAwarded = responseAnalytics.scoreAvailable
            ? responseAnalytics.correct * positiveMarks -
              responseAnalytics.wrong * negativeMarks
            : null;
          responseAnalytics.maximumMarks =
            positiveMarks === null
              ? null
              : responseAnalytics.total * positiveMarks;
          responseAnalytics.scoreComplete =
            responseAnalytics.scoreAvailable &&
            responseAnalytics.notEvaluable === 0;
        }

        return {
          id,
          total: qs.length,
          covered: qs.filter((q) => getState(progress, q).attempts.length > 0)
            .length,
          ready: qs.filter(isPracticeReady).length,

          date: metadata?.date || "",
          shift: metadata?.shift || "",
          paperFile: metadata?.paperFile || "",
          responseAnalytics,
          positiveMarks,
          negativeMarks,
        };
      }),
    [papers, bank, progress, paperRecords],
  );

  function renderImage(path, alt, className, paperId) {
    const normalized = normalizePath(path);
    // Remote Digialm images remain source links; local uploads resolve through IndexedDB Blobs.
    if (/^https?:\/\//i.test(String(path || ""))) {
      return (
        <a
          href={path}
          target="_blank"
          rel="noreferrer"
          className="source-image-link"
          title="Open original image"
        >
          <img
            className={className}
            src={path}
            alt={alt}
            loading="lazy"
            onError={(event) => {
              event.currentTarget.hidden = true;
            }}
          />
          <span className="source-image-fallback">Open source image</span>
        </a>
      );
    }
    const src = imageUrls[`${paperId}::${normalized}`];
    if (!src)
      return (
        <span className="tag-warning" role="status">
          Missing image: {normalized}
        </span>
      );
    return <img className={className} src={src} alt={alt} />;
  }

  // ---- Bilingual rendering ------------------------------------------------------------------------
  function languageView(q) {
    const view = isBilingual(q) ? bilingualView : "en";
    return { showEn: view !== "gu", showGu: view !== "en" };
  }

  function renderBilingualToggle(q) {
    if (!isBilingual(q)) return null;
    return (
      <div
        className="bilingual-toggle"
        role="group"
        aria-label="Question language"
      >
        {BILINGUAL_MODES.map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`bilingual-toggle-button${bilingualView === value ? " active" : ""}`}
            aria-pressed={bilingualView === value}
            onClick={() => setBilingualView(value)}
          >
            {label}
          </button>
        ))}
      </div>
    );
  }

  // Gujarati question: the snapshot image is the faithful rendering; extracted text is shown beside it only while reviewing.
  function renderGujaratiStem(q, { review = false } = {}) {
    const text =
      typeof q.question_guj_text === "string" ? q.question_guj_text.trim() : "";
    const mainImage = q.question_guj_image || null;
    const figures = !q.source?.hasGujQuestionSnapshot
      ? (q.question_guj_images || []).filter((path) => path !== mainImage)
      : [];
    const textClass = review ? "question-detail-stem" : "question-text";
    return (
      <>
        {mainImage && (
          <div className="source-image-wrap">
            {renderImage(
              mainImage,
              `Question ${getDisplayQuestionNumber(q)} (Gujarati)`,
              "question-image",
              q.paperId,
            )}
          </div>
        )}
        {figures.map((path, imageIndex) => (
          <div
            className="source-image-wrap"
            key={`${q.id}-guj-figure-${imageIndex}`}
          >
            {renderImage(
              path,
              `Question ${getDisplayQuestionNumber(q)} figure ${imageIndex + 1} (Gujarati)`,
              "question-image",
              q.paperId,
            )}
          </div>
        ))}
        {text && (!mainImage || review) && (
          <div
            className={`${textClass}${mainImage ? " guj-extracted-text" : ""}`}
            lang="gu"
          >
            {mainImage && (
              <small className="guj-extracted-label">Extracted text</small>
            )}
            {text}
          </div>
        )}
        {!text && !mainImage && (
          <div className={textClass}>
            Gujarati question text is not available in the source.
          </div>
        )}
      </>
    );
  }

  function renderGujaratiOption(q, optionIndex, { review = false } = {}) {
    const value = q.options_guj_text?.[optionIndex] || "";
    const source = q.option_guj_image_sources?.[optionIndex] || null;
    if (isImagePath(value)) {
      return renderImage(
        value,
        `Option ${LABELS[optionIndex]} (Gujarati)`,
        "option-image",
        q.paperId,
      );
    }
    return (
      <>
        {source &&
          renderImage(
            source,
            `Option ${LABELS[optionIndex]} (Gujarati)`,
            "option-image",
            q.paperId,
          )}
        {value && (!source || review) && (
          <span lang="gu" className={source ? "guj-extracted-text" : undefined}>
            {value}
          </span>
        )}
        {!value && !source && <em>Gujarati option unavailable</em>}
      </>
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <div className="eyebrow">
            LOCAL QUESTION BANK · {papers.length} PAPER(S)
          </div>
          <h1>PYQ Tracker</h1>
          <p>
            Question coverage, practice, and error review — stored locally in
            this browser
          </p>
        </div>
        <div className="topbar-actions">
          <button
            className="button analytics-nav-button"
            onClick={() => setAnalyticsOpen((open) => !open)}
          >
            <BarChart3 size={16} />{" "}
            {analyticsOpen ? "Question bank" : "Analytics"}
          </button>
        </div>
        {/* <div className="button-row">
           <button
             className="button light"
             onClick={() => exportFile("rrb-je-progress.json", progress)}
             disabled={!bank.length}
           >
             <Download size={16} /> Export progress
           </button>
         </div> */}
      </header>

      {analyticsOpen ? (
        <AnalyticsDashboard
          papers={paperRecords}
          onBack={() => setAnalyticsOpen(false)}
          onRevisit={(attempt) => {
            setReviewAttempt(attempt);
            setAnalyticsOpen(false);
            setExamOpen(true);
          }}
        />
      ) : (
        <main className="layout">
          {/* Mobile-only toggle; hidden on desktop by index.css. */}
          <button
            type="button"
            className="button outline sidebar-toggle"
            onClick={() => setSidebarOpen((open) => !open)}
            aria-expanded={sidebarOpen}
            aria-controls="app-sidebar"
          >
            {sidebarOpen ? <X size={16} /> : <Menu size={16} />}
            {sidebarOpen ? "Hide sidebar" : "Import / Practice menu"}
          </button>

          {/* Desktop sidebar remains visible; mobile visibility follows sidebarOpen. */}
          <aside
            id="app-sidebar"
            className={`sidebar panel ${sidebarOpen ? "sidebar-open" : "sidebar-closed"}`}
          >
            <h2>Import question bank</h2>
            <p className="section-subtitle">
              Start empty. Import one JSON question array or a ZIP containing
              questions.json and its image folder.
            </p>
            <label className="file-label">
              <span className="button primary full">
                <Upload size={16} /> Choose JSON or ZIP
              </span>
              <input
                type="file"
                accept=".json,.zip,application/json,application/zip"
                onChange={handleImport}
                disabled={dbBusy}
              />
            </label>
            {dbBusy && (
              <p role="status" className="inline-message">
                Validating and importing…
              </p>
            )}
            {dbMessage && (
              <div className="alert" role="status">
                <AlertTriangle size={16} />
                <span>{dbMessage}</span>
                <button
                  className="icon-button"
                  onClick={() => setDbMessage("")}
                  aria-label="Dismiss error"
                >
                  <X size={15} />
                </button>
              </div>
            )}
            {loadError && (
              <div className="alert" role="alert">
                <AlertTriangle size={16} />
                <span>{loadError}</span>
                <button
                  className="icon-button"
                  onClick={() => setLoadError("")}
                  aria-label="Dismiss error"
                >
                  <X size={15} />
                </button>
              </div>
            )}
            <div className="separator" />
            <h2>Practice setup</h2>
            <label>
              Subject
              <select
                value={subject}
                onChange={(e) => {
                  setSubject(e.target.value);
                  setTopic("All");
                }}
              >
                {/* <option value="Focus">Maths + Reasoning + Science</option> */}
                <option value="All">All subjects</option>
                {subjects.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Paper
              <select
                value={paper}
                onChange={(e) => {
                  setPaper(e.target.value);
                  setTopic("All");
                }}
              >
                <option value="All">All papers</option>
                {papers.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Topic
              <select value={topic} onChange={(e) => setTopic(e.target.value)}>
                <option value="All">All topics</option>
                {availableTopics.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <label>
              Mode
              <select value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="unseen">Unseen first</option>
                <option value="wrong">Wrong answers</option>
                <option value="all">All · unseen then repeats</option>
                <option value="review">Marked for review</option>
              </select>
            </label>
            <label>
              Session size
              <select value={size} onChange={(e) => setSize(e.target.value)}>
                {["10", "20", "30", "50", "100"].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <div className="button-row">
              <button
                className="button primary"
                onClick={() => startSession(false)}
                disabled={!bank.length || dbBusy}
              >
                Start session
              </button>
              <button
                className="button outline"
                title="Shuffle questions"
                onClick={() => startSession(true)}
                disabled={!bank.length || dbBusy}
              >
                <Shuffle size={16} />
              </button>
            </div>
            <button
              className="button primary full exam-launch-button"
              onClick={() => setExamOpen(true)}
              disabled={
                !bank.some(
                  (q) =>
                    q.practiceReady &&
                    !q.visualReviewNeeded &&
                    Number.isInteger(q.correctAnswerIndex),
                )
              }
            >
              <Clock3 size={15} /> Exam simulation
            </button>
            <p className="fineprint">
              Timed exam mode with section controls, question palette and
              deferred scoring.
            </p>
            <div className="separator" />
            <h2>Overall coverage</h2>
            <div className="stats">
              <div>
                <small>Questions</small>
                <b>{bank.length}</b>
              </div>
              <div>
                <small>Covered</small>
                <b>{attemptedQuestions.length}</b>
              </div>
              <div>
                <small>Accuracy</small>
                <b>
                  {allTries
                    ? `${Math.round((correctTries / allTries) * 100)}%`
                    : "—"}
                </b>
              </div>
            </div>
            <div className="overall-progress">
              <span
                style={{
                  width: `${bank.length ? (attemptedQuestions.length / bank.length) * 100 : 0}%`,
                }}
              />
            </div>
            <label className="file-label">
              Import progress backup
              <input
                type="file"
                accept=".json,application/json"
                onChange={importProgress}
                disabled={dbBusy || !bank.length}
              />
            </label>
            {importMessage && (
              <p className="inline-message" role="status">
                {importMessage}
              </p>
            )}

            <button
              className="button outline full"
              onClick={() => exportQuestionBank("all")}
              disabled={!bank.length || dbBusy}
            >
              <Download size={14} /> Export all papers (ZIP)
            </button>

            <button
              className="button outline full"
              onClick={() => exportQuestionBank("paper")}
              disabled={
                !bank.some((q) => q.paperId === coveragePaper) || dbBusy
              }
            >
              <Download size={14} /> Export selected paper (ZIP)
            </button>

            <button
              className="button ghost full"
              onClick={() => {
                if (
                  window.confirm(
                    "Reset all saved attempts, review marks, and notes?",
                  )
                ) {
                  setProgress({});
                  localStorage.removeItem(PROGRESS_KEY);
                }
              }}
              disabled={!bank.length}
            >
              <RotateCcw size={14} /> Reset progress
            </button>
            <p className="fineprint">
              Questions and extracted images persist in this browser. Export
              backups before clearing browser data. This app does not sync
              between devices.
            </p>
          </aside>

          {/* Target for scrolling to question-review warnings. */}
          <section className="main-column" id="main-content">
            {sessionError && (
              <div className="alert" role="status">
                <AlertTriangle size={16} />
                <span>{sessionError}</span>
                <button
                  className="icon-button"
                  onClick={() => setSessionError("")}
                  aria-label="Dismiss error"
                >
                  <X size={15} />
                </button>
              </div>
            )}
            {/* Target for scrolling directly to the opened question. */}
            <section className="panel quiz-panel" id="quiz-panel">
              {!current ? (
                completedSession ? (
                  <div className="completion">
                    <CheckCircle2 size={38} />
                    <h2>Session complete</h2>
                    <p>
                      You answered {completedSession.answered} of{" "}
                      {completedSession.total} questions.
                    </p>
                    <div className="completion-stats">
                      <div>
                        <b>{completedSession.correct}</b>
                        <small>Correct</small>
                      </div>
                      <div>
                        <b>{completedSession.incorrect}</b>
                        <small>Incorrect</small>
                      </div>
                      <div>
                        <b>
                          {completedSession.answered
                            ? `${Math.round((completedSession.correct / completedSession.answered) * 100)}%`
                            : "—"}
                        </b>
                        <small>Accuracy</small>
                      </div>
                    </div>
                    <button
                      className="button primary"
                      onClick={() => startSession(false)}
                    >
                      Start another session
                    </button>
                  </div>
                ) : (
                  <div className="empty">
                    {bank.length ? (
                      <CircleHelp size={34} />
                    ) : (
                      <FileJson size={36} />
                    )}
                    <h2>
                      {bank.length
                        ? "Ready to practise"
                        : "Your question bank is empty"}
                    </h2>
                    <p>
                      {bank.length
                        ? "Choose filters and start a session. Incomplete questions remain in Paper coverage for review."
                        : "Upload a JSON array of questions, or a ZIP containing questions.json and all referenced images. Nothing is seeded automatically."}
                    </p>
                    {!bank.length && (
                      <p>
                        <strong>Accepted:</strong> .json or .zip
                      </p>
                    )}
                    {bank.length > 0 && (
                      <button
                        className="button primary"
                        onClick={() => startSession(false)}
                      >
                        Start session
                      </button>
                    )}
                    <PaperImport
                      onImport={async (paper) => {
                        await savePaperToIndexedDB(paper);
                      }}
                      onCancel={() => navigate(-1)}
                    />
                  </div>
                )
              ) : (
                <>
                  <div className="question-meta">
                    <span>
                      {idx + 1} / {session.length} · {current.id}
                    </span>
                    <span>
                      {current.paperId} · Q{getDisplayQuestionNumber(current)}
                    </span>
                  </div>
                  <div className="overall-progress">
                    <span
                      style={{
                        width: `${((idx + 1) / session.length) * 100}%`,
                      }}
                    />
                  </div>
                  <div className="tags">
                    <span>{current.subject || "Unclassified"}</span>
                    <span>{current.topic || "Unclassified"}</span>
                    <span
                      className={
                        getState(progress, current).attempts.length
                          ? "tag-covered"
                          : "tag-uncovered"
                      }
                    >
                      {getState(progress, current).attempts.length
                        ? "Covered"
                        : "Uncovered"}
                    </span>
                    {current.answerValidation === "source-key-unverified" && (
                      <span className="tag-warning">Key unverified</span>
                    )}
                  </div>
                  {renderBilingualToggle(current)}
                  {languageView(current).showEn && (
                    <>
                      {languageView(current).showGu && (
                        <div className="bilingual-lang-badge">English</div>
                      )}
                      {current.comprehension && (
                        <div className="question-passage">
                          <strong>Passage</strong>
                          <div>{current.comprehension}</div>
                          {(current.comprehensionImages || []).map(
                            (path, imageIndex) =>
                              renderImage(
                                path,
                                `Passage figure ${imageIndex + 1}`,
                                "question-image",
                                current.paperId,
                              ),
                          )}
                        </div>
                      )}
                      {current.question && (
                        <div className="question-text">{current.question}</div>
                      )}
                      {!current.question &&
                        !current.questionImage &&
                        !(current.comprehensionImages || []).length && (
                          <div className="question-text">
                            Question text missing — review the source.
                          </div>
                        )}
                      {current.questionImage && (
                        <div className="source-image-wrap">
                          {renderImage(
                            current.questionImage,
                            `Question ${getDisplayQuestionNumber(current)}`,
                            "question-image",
                            current.paperId,
                          )}
                        </div>
                      )}
                      {(!current.source?.hasQuestionSnapshot
                        ? (current.questionImages || []).filter(
                            (path) => path !== current.questionImage,
                          )
                        : []
                      ).map((path, imageIndex) => (
                        <div
                          className="source-image-wrap"
                          key={`${current.id}-figure-${imageIndex}`}
                        >
                          {renderImage(
                            path,
                            `Question ${getDisplayQuestionNumber(current)} figure ${imageIndex + 1}`,
                            "question-image",
                            current.paperId,
                          )}
                        </div>
                      ))}
                    </>
                  )}
                  {languageView(current).showGu && (
                    <>
                      {languageView(current).showEn && (
                        <div className="bilingual-lang-badge" lang="gu">
                          ગુજરાતી
                        </div>
                      )}
                      {renderGujaratiStem(current)}
                    </>
                  )}
                  {current.reviewReasons?.length > 0 && (
                    <div className="alert">
                      <AlertTriangle size={16} />
                      <span>
                        Review required: {current.reviewReasons.join("; ")}
                      </span>
                    </div>
                  )}
                  <div className="options">
                    {(current.options || []).map((option, i) => {
                      const imageOption = isImagePath(option);
                      let cls = "option";
                      if (selected === i) cls += " selected";
                      if (checked && i === current.correctAnswerIndex)
                        cls += " correct";
                      else if (checked && selected === i) cls += " incorrect";
                      return (
                        <button
                          key={`${current.id}-${i}`}
                          className={cls}
                          onClick={() => !checked && setSelected(i)}
                          disabled={checked}
                        >
                          <span className="option-label">{LABELS[i]}</span>
                          <span className="option-languages">
                            {languageView(current).showEn && (
                              <span className="option-language">
                                {imageOption ? (
                                  renderImage(
                                    option,
                                    `Option ${LABELS[i]}`,
                                    "option-image",
                                    current.paperId,
                                  )
                                ) : (
                                  <span>
                                    {option || (
                                      <em>
                                        Option text missing — review required
                                      </em>
                                    )}
                                    {current.optionImageSources?.[i] &&
                                      renderImage(
                                        current.optionImageSources[i],
                                        `Option ${LABELS[i]} image`,
                                        "option-image",
                                        current.paperId,
                                      )}
                                  </span>
                                )}
                              </span>
                            )}
                            {languageView(current).showGu && (
                              <span className="option-language" lang="gu">
                                {renderGujaratiOption(current, i)}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {checked && (
                    <div
                      className={`feedback ${selected === current.correctAnswerIndex ? "success" : "error"}`}
                    >
                      <strong>
                        {selected === current.correctAnswerIndex
                          ? "Correct"
                          : "Incorrect"}
                      </strong>
                      <span>
                        Answer:{" "}
                        {Number.isInteger(current.correctAnswerIndex)
                          ? isImagePath(
                              current.options[current.correctAnswerIndex],
                            )
                            ? `Option ${LABELS[current.correctAnswerIndex]}`
                            : current.correctAnswer ||
                              current.options[current.correctAnswerIndex]
                          : "Answer key unavailable"}
                      </span>
                      {current.notes && <small>{current.notes}</small>}
                      {current.answerValidation === "source-key-unverified" && (
                        <small>
                          Answer key has not been independently verified.
                        </small>
                      )}
                    </div>
                  )}
                  {/* <label className="note-label">
                   Memory trick / explanation note
                   <textarea
                     value={noteDraft}
                     onChange={(e) => {
                       const value = e.target.value;
                       setNoteDraft(value);
                       updateQuestionState(current, (s) => ({
                         ...s,
                         note: value,
                       }));
                     }}
                     rows={2}
                     placeholder="Shortcut, mnemonic, or explanation…"
                   />
                 </label> */}
                  <div className="button-row question-controls">
                    <button
                      className="button outline"
                      onClick={previous}
                      disabled={idx === 0}
                    >
                      <ChevronLeft size={16} /> Previous
                    </button>
                    <button
                      className="button outline"
                      onClick={() => toggleMark()}
                    >
                      <Bookmark size={16} />
                      {currentState?.marked ? "Unmark" : "Review"}
                    </button>
                    {/* <button className="button outline" onClick={() => saveNote()}>
                    <Save size={15} /> Save note
                  </button> */}
                    {!checked ? (
                      <button
                        className="button primary"
                        onClick={checkAnswer}
                        disabled={selected === null}
                      >
                        Check answer
                      </button>
                    ) : (
                      <button className="button primary" onClick={next}>
                        {idx === session.length - 1 ? "Finish" : "Next"}{" "}
                        <ChevronRight size={16} />
                      </button>
                    )}
                  </div>
                </>
              )}
            </section>

            <section className="panel coverage-panel">
              <div className="section-heading">
                <div>
                  <h2>Paper-wise coverage</h2>
                  <p className="section-subtitle">
                    Add papers and questions manually, or import an existing
                    question bank. Incomplete questions remain available for
                    review.
                  </p>
                </div>

                <div className="coverage-actions">
                  <button
                    className="button primary"
                    disabled={dbBusy}
                    onClick={() => {
                      setPaperForm({
                        id: "",
                        date: "",
                        shift: "",
                        paperFile: "",
                      });
                      setManualPaperOpen((open) => !open);
                      setResponseSheetOpen(false);
                      setManualEntryOpen(false);
                    }}
                  >
                    <Plus size={14} /> Add paper
                  </button>

                  <button
                    className="button outline"
                    disabled={dbBusy}
                    onClick={() => {
                      setResponseSheetOpen((open) => !open);
                      setManualPaperOpen(false);
                      setManualEntryOpen(false);
                      setResponseSheetError("");
                    }}
                  >
                    <Upload size={14} /> Import response sheet
                  </button>

                  <button
                    className="button outline"
                    disabled={dbBusy}
                    onClick={() => {
                      setTaxonomySubject(
                        manualQuestionDraft?.subject || subjects[0] || "",
                      );
                      setCategoryManagerOpen((open) => !open);
                    }}
                  >
                    <Tags size={14} /> Manage subjects & topics
                  </button>

                  <button
                    className="button ghost"
                    onClick={() => {
                      if (
                        window.confirm(
                          "Reset all saved attempts, review marks, and notes?",
                        )
                      ) {
                        setProgress({});
                      }
                    }}
                    disabled={!bank.length}
                  >
                    <RotateCcw size={14} /> Reset progress
                  </button>
                </div>
              </div>
              {manualPaperOpen && (
                <div className="manual-builder">
                  <div className="manual-builder-heading">
                    <div>
                      <h3>Create a new paper</h3>
                      <p>
                        Enter the paper details first. You will add its
                        questions individually after creating it.
                      </p>
                    </div>

                    <button
                      className="icon-button"
                      onClick={() => setManualPaperOpen(false)}
                      aria-label="Close paper form"
                    >
                      <X size={17} />
                    </button>
                  </div>

                  <div className="manual-form-grid">
                    <label>
                      Paper ID <span className="required-mark">*</span>
                      <input
                        type="text"
                        value={paperForm.id}
                        onChange={(e) =>
                          setPaperForm((p) => ({
                            ...p,
                            id: e.target.value,
                          }))
                        }
                        placeholder="RRB-JE-2024-S1"
                        maxLength={80}
                      />
                      <small>
                        Use letters, numbers, hyphens, or underscores.
                      </small>
                    </label>

                    <label>
                      Exam date
                      <input
                        type="date"
                        value={paperForm.date}
                        onChange={(e) =>
                          setPaperForm((p) => ({
                            ...p,
                            date: e.target.value,
                          }))
                        }
                      />
                    </label>

                    <label>
                      Shift
                      <input
                        type="text"
                        value={paperForm.shift}
                        onChange={(e) =>
                          setPaperForm((p) => ({
                            ...p,
                            shift: e.target.value,
                          }))
                        }
                        placeholder="Shift 1 / 09:00–10:30"
                      />
                    </label>

                    <label>
                      Source PDF filename
                      <input
                        type="text"
                        value={paperForm.paperFile}
                        onChange={(e) =>
                          setPaperForm((p) => ({
                            ...p,
                            paperFile: e.target.value,
                          }))
                        }
                        placeholder="rrb-je-2024-shift-1.pdf"
                      />
                    </label>
                  </div>

                  <div className="button-row manual-action-row">
                    <button
                      className="button primary"
                      onClick={handleCreateManualPaper}
                      disabled={dbBusy}
                    >
                      <Plus size={15} /> Create paper & add questions
                    </button>

                    <button
                      className="button outline"
                      onClick={() => setManualPaperOpen(false)}
                      disabled={dbBusy}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {responseSheetOpen && (
                <div className="manual-builder">
                  <div className="manual-builder-heading">
                    <div>
                      <h3>Import TCS iON / Digialm response sheet</h3>
                      <p>
                        Import a saved HTML response sheet or fetch its page
                        URL. Both inputs use the same TCS iON / Digialm parser.
                      </p>
                    </div>
                    <button
                      className="icon-button"
                      onClick={() => {
                        setResponseSheetOpen(false);
                        setResponseSheetFile(null);
                        setResponseSheetHtml("");
                        setResponseSheetUrl("");
                        setResponseSheetSourceLabel("");
                        setResponseSheetPreview(null);
                        setResponseSheetError("");
                      }}
                      aria-label="Close response-sheet importer"
                    >
                      <X size={17} />
                    </button>
                  </div>

                  <div className="manual-form-grid">
                    <label>
                      Paper ID <span className="required-mark">*</span>
                      <input
                        type="text"
                        value={responseSheetPaperId}
                        onChange={(e) =>
                          setResponseSheetPaperId(
                            e.target.value.replace(/\s+/g, "-"),
                          )
                        }
                        placeholder="RRB-JE-2026-10-27-S1"
                        maxLength={80}
                      />
                      <small>
                        Unique ID used to identify this paper in PYPA.
                      </small>
                    </label>

                    <label className="response-url-field">
                      Response-sheet URL
                      <input
                        type="url"
                        value={responseSheetUrl}
                        onChange={(e) => setResponseSheetUrl(e.target.value)}
                        placeholder="https://rrb.digialm.com/..."
                        disabled={dbBusy}
                      />
                      <small>
                        Paste the full response-sheet page URL. URL fetching
                        requires the configured Worker endpoint.
                      </small>
                      <button
                        type="button"
                        className="button outline"
                        onClick={handleFetchResponseSheetUrl}
                        disabled={dbBusy || !responseSheetUrl.trim()}
                      >
                        <Download size={14} />{" "}
                        {dbBusy ? "Fetching…" : "Fetch from URL"}
                      </button>
                    </label>
                    <label>
                      HTML response sheet{" "}
                      <span className="required-mark">*</span>
                      <input
                        type="file"
                        accept=".html,.htm,text/html"
                        onChange={handleResponseSheetFileChange}
                        disabled={dbBusy}
                      />
                      <small>
                        Upload a saved .html or .htm file, or use the URL field
                        above.
                      </small>
                    </label>
                  </div>

                  {responseSheetError && (
                    <div className="alert" role="alert">
                      <AlertTriangle size={16} />
                      <span>{responseSheetError}</span>
                    </div>
                  )}

                  {responseSheetPreview && (
                    <div className="stats">
                      <div>
                        <small>Questions found</small>
                        <b>{responseSheetPreview.metadata.totalQuestions}</b>
                      </div>
                      <div>
                        <small>Embedded images</small>
                        <b>{responseSheetPreview.imageEntries.length}</b>
                      </div>
                      <div>
                        <small>Needs review</small>
                        <b>{responseSheetPreview.questionIssues.length}</b>
                      </div>
                    </div>
                  )}

                  {responseSheetPreview?.metadata && (
                    <p className="section-subtitle">
                      <strong>
                        {responseSheetPreview.metadata.examGroup ||
                          "Exam group not detected"}
                      </strong>
                      {" · "}
                      {responseSheetPreview.metadata.dateText ||
                        "Date not detected"}
                      {" · "}
                      {responseSheetPreview.metadata.shift ||
                        "Shift not detected"}
                      {responseSheetSourceLabel && (
                        <>
                          {" "}
                          Source:{" "}
                          <span
                            title={responseSheetSourceLabel}
                            style={{
                              display: "inline-block",
                              maxWidth: "200px",
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              verticalAlign: "bottom",
                            }}
                          >
                            {responseSheetSourceLabel}
                          </span>
                        </>
                      )}
                      {responseSheetPreview.questionIssues.length > 0 && (
                        <>
                          {" · "}
                          {responseSheetPreview.questionIssues.length}{" "}
                          question(s) contain structural issues and will be
                          flagged for review.
                        </>
                      )}
                    </p>
                  )}

                  <div className="button-row manual-action-row">
                    <button
                      className="button primary"
                      onClick={handleImportResponseSheet}
                      disabled={
                        dbBusy ||
                        !responseSheetHtml ||
                        !responseSheetPaperId.trim()
                      }
                    >
                      <Upload size={15} />{" "}
                      {dbBusy ? "Importing…" : "Import questions"}
                    </button>
                    <button
                      className="button outline"
                      onClick={() => {
                        setResponseSheetOpen(false);
                        setResponseSheetFile(null);
                        setResponseSheetHtml("");
                        setResponseSheetUrl("");
                        setResponseSheetSourceLabel("");
                        setResponseSheetPreview(null);
                        setResponseSheetPaperId("");
                        setResponseSheetError("");
                      }}
                      disabled={dbBusy}
                    >
                      Cancel
                    </button>
                  </div>
                  <p className="fineprint">
                    The parser supports the common TCS iON / Digialm
                    response-sheet layout. Embedded images are stored locally;
                    linked Digialm images remain as full source URLs. Green
                    official-answer markers are imported as source-key-verified.
                    URL fetching uses a restricted server-side Worker because
                    Digialm blocks direct browser requests with CORS.
                  </p>
                </div>
              )}

              {categoryManagerOpen && (
                <div className="category-manager">
                  <div className="manual-builder-heading">
                    <div>
                      <h3>Manage subjects & topics</h3>
                      <p>
                        Create categories here. Question entry uses dropdowns,
                        so you cannot accidentally create duplicate categories
                        by typing.
                      </p>
                    </div>

                    <button
                      className="icon-button"
                      onClick={() => setCategoryManagerOpen(false)}
                      aria-label="Close category manager"
                    >
                      <X size={17} />
                    </button>
                  </div>

                  <div className="category-manager-grid">
                    <div className="category-manager-card">
                      <h4>Subjects</h4>

                      <label>
                        New subject name
                        <input
                          type="text"
                          value={subjectNameDraft}
                          onChange={(e) => setSubjectNameDraft(e.target.value)}
                          placeholder="e.g. General Awareness"
                        />
                      </label>

                      <button
                        className="button primary"
                        onClick={handleAddSubject}
                        disabled={dbBusy || !subjectNameDraft.trim()}
                      >
                        <Plus size={14} /> Add subject
                      </button>
                    </div>

                    <div className="category-manager-card">
                      <h4>Topics</h4>

                      <label>
                        Select parent subject
                        <select
                          value={taxonomySubject}
                          onChange={(e) => setTaxonomySubject(e.target.value)}
                        >
                          <option value="">Select subject</option>

                          {subjects.map((value) => (
                            <option key={value} value={value}>
                              {value}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label>
                        New topic name
                        <input
                          type="text"
                          value={topicNameDraft}
                          onChange={(e) => setTopicNameDraft(e.target.value)}
                          placeholder="e.g. Percentage"
                        />
                      </label>

                      <button
                        className="button primary"
                        onClick={handleAddTopic}
                        disabled={
                          dbBusy || !taxonomySubject || !topicNameDraft.trim()
                        }
                      >
                        <Plus size={14} /> Add topic to subject
                      </button>

                      {taxonomySubject && (
                        <p className="category-parent-hint">
                          This topic will belong to{" "}
                          <strong>{taxonomySubject}</strong>.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}
              {manualEntryOpen && manualQuestionDraft && (
                <div
                  className="manual-builder manual-question-builder"
                  id="manual-question-builder"
                >
                  <div className="manual-builder-heading">
                    <div>
                      <h3>
                        Add question · {manualEntryPaperId} · Q
                        {manualQuestionDraft.questionNumber}
                      </h3>

                      <p>
                        Question ID:{" "}
                        <strong>
                          {makeManualQuestionId(
                            manualEntryPaperId,
                            manualQuestionDraft.questionNumber,
                          )}
                        </strong>
                        {" · "}
                        Question numbers are generated automatically.
                      </p>
                    </div>

                    <button
                      className="icon-button"
                      onClick={() => {
                        setManualEntryOpen(false);
                        setManualQuestionDraft(null);
                      }}
                      aria-label="Finish adding questions"
                    >
                      <X size={17} />
                    </button>
                  </div>

                  {/* Subject and topic are dropdowns, not free-text inputs. */}
                  <div className="manual-form-grid">
                    <label>
                      Subject <span className="required-mark">*</span>
                      <select
                        required
                        value={manualQuestionDraft.subject}
                        onChange={(e) =>
                          setManualQuestionDraft((p) => ({
                            ...p,
                            subject: e.target.value,
                            topic: "",
                          }))
                        }
                      >
                        <option value="">Select subject</option>

                        {subjects.map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label>
                      Topic
                      <select
                        value={manualQuestionDraft.topic}
                        disabled={!manualQuestionDraft.subject}
                        onChange={(e) =>
                          setManualQuestionDraft((p) => ({
                            ...p,
                            topic: e.target.value,
                          }))
                        }
                      >
                        <option value="">No topic / not classified</option>

                        {manualTopicOptions.map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <button
                    type="button"
                    className="button outline manual-manage-categories"
                    onClick={() => {
                      setTaxonomySubject(
                        manualQuestionDraft.subject || subjects[0] || "",
                      );
                      setCategoryManagerOpen((open) => !open);
                    }}
                  >
                    <Tags size={14} /> Add or manage categories
                  </button>

                  <label className="manual-field">
                    Question text <span className="required-mark">*</span>
                    <textarea
                      rows={4}
                      value={manualQuestionDraft.question}
                      onChange={(e) =>
                        setManualQuestionDraft((p) => ({
                          ...p,
                          question: e.target.value,
                        }))
                      }
                      placeholder="Enter the complete question..."
                    />
                  </label>

                  {/* Optional question image. The file is stored in IndexedDB, not as a URL. */}
                  <div className="manual-image-field">
                    <label>
                      Question image{" "}
                      <span className="edit-image-hint">(optional)</span>
                      <input
                        id="manual-question-image"
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,image/svg+xml"
                        onChange={(e) =>
                          setManualQuestionDraft((p) => ({
                            ...p,
                            questionImageFile: e.target.files?.[0] || null,
                          }))
                        }
                      />
                    </label>

                    {manualQuestionDraft.questionImageFile && (
                      <div className="manual-selected-image">
                        {manualImagePreviewUrls.question && (
                          <img
                            className="manual-image-preview"
                            src={manualImagePreviewUrls.question}
                            alt="Question image preview"
                          />
                        )}

                        <small>
                          Selected: {manualQuestionDraft.questionImageFile.name}
                        </small>

                        <button
                          type="button"
                          className="button ghost"
                          onClick={() => {
                            setManualQuestionDraft((p) => ({
                              ...p,
                              questionImageFile: null,
                            }));

                            const input = document.getElementById(
                              "manual-question-image",
                            );

                            if (input) input.value = "";
                          }}
                        >
                          Remove image
                        </button>
                      </div>
                    )}
                  </div>

                  <h4 className="manual-subheading">
                    Answer options <span className="required-mark">*</span>
                  </h4>

                  <div className="manual-options-grid">
                    {manualQuestionDraft.options.map((option, index) => {
                      const file = manualQuestionDraft.optionImageFiles[index];

                      return (
                        <div className="manual-option-card" key={index}>
                          <label>
                            Option {LABELS[index]}
                            <input
                              type="text"
                              value={file ? "" : option}
                              disabled={Boolean(file)}
                              onChange={(e) =>
                                setManualQuestionDraft((p) => ({
                                  ...p,
                                  options: p.options.map((value, i) =>
                                    i === index ? e.target.value : value,
                                  ),
                                }))
                              }
                              placeholder={
                                file
                                  ? "Image selected"
                                  : `Enter option ${LABELS[index]}`
                              }
                            />
                          </label>

                          <label>
                            Or attach an option image
                            <input
                              id={`manual-option-image-${index}`}
                              type="file"
                              accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,image/svg+xml"
                              onChange={(e) => {
                                const selectedFile =
                                  e.target.files?.[0] || null;

                                setManualQuestionDraft((p) => ({
                                  ...p,
                                  optionImageFiles: {
                                    ...p.optionImageFiles,
                                    [index]: selectedFile,
                                  },
                                }));
                              }}
                            />
                          </label>

                          {file && (
                            <div className="manual-selected-image">
                              {manualImagePreviewUrls[`option-${index}`] && (
                                <img
                                  className="manual-image-preview"
                                  src={
                                    manualImagePreviewUrls[`option-${index}`]
                                  }
                                  alt={`Option ${LABELS[index]} preview`}
                                />
                              )}

                              <small>Selected: {file.name}</small>

                              <button
                                type="button"
                                className="button ghost"
                                onClick={() => {
                                  setManualQuestionDraft((p) => ({
                                    ...p,
                                    optionImageFiles: {
                                      ...p.optionImageFiles,
                                      [index]: null,
                                    },
                                  }));

                                  const input = document.getElementById(
                                    `manual-option-image-${index}`,
                                  );

                                  if (input) input.value = "";
                                }}
                              >
                                Remove image / switch to text
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <div className="manual-form-grid">
                    <label>
                      Correct answer <span className="required-mark">*</span>
                      <select
                        required
                        value={manualQuestionDraft.correctAnswerIndex}
                        onChange={(e) =>
                          setManualQuestionDraft((p) => ({
                            ...p,
                            correctAnswerIndex: e.target.value,
                          }))
                        }
                      >
                        <option value="">Select correct answer</option>

                        {LABELS.map((label, index) => (
                          <option key={label} value={index}>
                            Option {label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label>
                      Memory trick / explanation
                      <textarea
                        rows={3}
                        value={manualQuestionDraft.note}
                        onChange={(e) =>
                          setManualQuestionDraft((p) => ({
                            ...p,
                            note: e.target.value,
                          }))
                        }
                        placeholder="Shortcut, mnemonic, explanation, or formula..."
                      />
                    </label>
                  </div>

                  <label className="edit-verify-row manual-verify-row">
                    <input
                      type="checkbox"
                      checked={manualQuestionDraft.verified}
                      onChange={(e) =>
                        setManualQuestionDraft((p) => ({
                          ...p,
                          verified: e.target.checked,
                        }))
                      }
                    />
                    I verified the question, all four options, the correct
                    answer, and any required images.
                  </label>

                  <div className="button-row manual-action-row">
                    <button
                      className="button primary"
                      onClick={handleSaveManualQuestion}
                      disabled={dbBusy}
                    >
                      <Save size={15} /> Save question & add next
                    </button>

                    <button
                      className="button outline"
                      disabled={dbBusy}
                      onClick={() => {
                        setManualEntryOpen(false);
                        setManualQuestionDraft(null);
                        setDbMessage(
                          `Finished manual entry for ${manualEntryPaperId}. The paper and saved questions are retained.`,
                        );
                      }}
                    >
                      Finish paper entry
                    </button>
                  </div>
                </div>
              )}

              {paperStats.length === 0 ? (
                <div className="empty-list">
                  No papers yet. Import a JSON file or ZIP to populate this
                  section.
                </div>
              ) : (
                <div className="paper-cards">
                  {paperStats.map((p) => (
                    <div
                      key={p.id}
                      className={`paper-card  ${coveragePaper === p.id ? "active" : ""}`}
                    >
                      <button
                        className="paper-card-select"
                        onClick={() => {
                          setCoveragePaper(p.id);
                          setCoverageSubject("All"); // Reset subject for the new paper.
                          setCoverageTopic("All"); // Reset topic for the new paper.
                          setCoverageOpen(true);
                        }}
                      >
                        <span className="paper-card-title">
                          {p.paperFile || p.id}
                        </span>
                        <strong>
                          {p.total ? `${p.covered}/${p.total}` : "0"}
                        </strong>

                        <small>
                          {p.total
                            ? `${p.covered} covered · ${p.ready} practice-ready`
                            : "No questions added yet"}
                        </small>

                        {(p.date || p.shift) && (
                          <small>
                            {[p.date, p.shift].filter(Boolean).join(" · ")}
                          </small>
                        )}
                        <span className="mini-progress">
                          <span
                            style={{
                              width: `${p.total ? (p.covered / p.total) * 100 : 0}%`,
                            }}
                          />
                        </span>
                      </button>
                      <div className="paper-card-actions">
                        <button
                          className="button outline"
                          disabled={dbBusy}
                          onClick={() => startManualQuestionEntry(p.id)}
                        >
                          <Plus size={13} /> Add questions
                        </button>

                        {p.responseAnalytics && (
                          <button
                            className="button outline"
                            type="button"
                            onClick={() =>
                              setMarksPaperId((current) =>
                                current === p.id ? null : p.id,
                              )
                            }
                            aria-expanded={marksPaperId === p.id}
                          >
                            {marksPaperId === p.id
                              ? "Hide marks"
                              : "View marks"}
                          </button>
                        )}

                        <button
                          className="button delete-paper-button"
                          disabled={dbBusy}
                          onClick={() => handleDeletePaper(p.id)}
                        >
                          Delete paper
                        </button>
                      </div>
                      {marksPaperId === p.id && p.responseAnalytics && (
                        <div className="paper-marks-panel">
                          <strong>Original response-sheet result</strong>
                          {p.responseAnalytics.scoreAvailable ? (
                            <>
                              <p className="paper-marks-score">
                                <b>
                                  {p.responseAnalytics.scoreComplete
                                    ? "Calculated marks"
                                    : "Partial calculated marks"}
                                  :
                                </b>{" "}
                                {Number(
                                  p.responseAnalytics.marksAwarded,
                                ).toFixed(2)}
                                {Number.isFinite(
                                  p.responseAnalytics.maximumMarks,
                                ) &&
                                  ` / ${Number(p.responseAnalytics.maximumMarks).toFixed(2)}`}
                              </p>
                              <div className="paper-marks-grid">
                                <span>
                                  <b>Attempted</b>
                                  {p.responseAnalytics.attempted}
                                </span>
                                <span>
                                  <b>Correct</b>
                                  {p.responseAnalytics.correct}
                                </span>
                                <span>
                                  <b>Wrong</b>
                                  {p.responseAnalytics.wrong}
                                </span>
                                <span>
                                  <b>Unattempted</b>
                                  {p.responseAnalytics.unattempted}
                                </span>
                                {p.responseAnalytics.notEvaluable > 0 && (
                                  <span>
                                    <b>Not evaluable</b>
                                    {p.responseAnalytics.notEvaluable}
                                  </span>
                                )}
                              </div>
                              <div className="paper-marks-scheme">
                                <span>
                                  Correct: +{p.positiveMarks ?? "N/A"}
                                </span>
                                <span>
                                  Incorrect:{" "}
                                  {p.negativeMarks === null
                                    ? "N/A"
                                    : `-${p.negativeMarks}`}
                                </span>
                              </div>
                            </>
                          ) : (
                            <p className="paper-marks-warning">
                              Marking scheme was not detected. Correct/wrong
                              counts are available, but marks cannot be
                              calculated reliably.
                            </p>
                          )}

                          {p.responseAnalytics.notEvaluable > 0 && (
                            <p className="paper-marks-warning">
                              {p.responseAnalytics.notEvaluable} attempted
                              response(s) had no identifiable official answer.
                              The displayed score excludes these responses and
                              is incomplete.
                            </p>
                          )}
                          <small>
                            Based on the candidate's original responses in the
                            imported HTML, not later PYPA practice attempts.
                          </small>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {coveragePaper && (
                <>
                  <div className="coverage-browser-head">
                    <h3>{coveragePaper} · Questions</h3>

                    <div className="coverage-browser-actions">
                      <button
                        className="button primary"
                        disabled={dbBusy}
                        onClick={() => startManualQuestionEntry(coveragePaper)}
                      >
                        <Plus size={14} /> Add question
                      </button>

                      <button
                        className="button ghost"
                        onClick={() => setCoverageOpen((v) => !v)}
                      >
                        {coverageOpen ? "Hide list" : "Show list"}{" "}
                        <Eye size={14} />
                      </button>
                    </div>
                  </div>
                  {coverageOpen && (
                    <>
                      <div className="coverage-filters">
                        <label className="search-box">
                          <Search size={15} />
                          <input
                            value={coverageSearch}
                            onChange={(e) => setCoverageSearch(e.target.value)}
                            placeholder="Search question, topic, ID…"
                          />
                        </label>
                        <select
                          value={coverageStatus}
                          onChange={(e) => setCoverageStatus(e.target.value)}
                          aria-label="Filter question status"
                        >
                          {[
                            "All",
                            "Covered",
                            "Uncovered",
                            "Has errors",
                            "Review",
                            "Needs review",
                          ].map((s) => (
                            <option key={s}>{s}</option>
                          ))}
                        </select>
                        {/* New: filter questions by subject within the selected paper. */}
                        <select
                          value={coverageSubject}
                          onChange={(e) => {
                            setCoverageSubject(e.target.value);

                            // Reset topic because it may not belong to the newly selected subject.
                            setCoverageTopic("All");
                          }}
                          aria-label="Filter questions by subject"
                        >
                          <option value="All">All subjects</option>
                          {coverageSubjects.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>

                        {/* New: available topics depend on the selected subject. */}
                        <select
                          value={coverageTopic}
                          onChange={(e) => setCoverageTopic(e.target.value)}
                          aria-label="Filter questions by topic"
                        >
                          <option value="All">All topics</option>
                          {coverageTopics.map((t) => (
                            <option key={t} value={t}>
                              {t}
                            </option>
                          ))}
                        </select>
                      </div>
                      <p className="coverage-count">
                        Showing {coverageQuestions.length} of{" "}
                        {bank.filter((q) => q.paperId === coveragePaper).length}{" "}
                        questions
                      </p>
                      <div className="coverage-question-list">
                        {coverageQuestions.map((q) => {
                          const state = getState(progress, q);
                          const ready = isPracticeReady(q);
                          const editing = editingQuestionId === q.id;
                          return (
                            <div className="coverage-question" key={q.id}>
                              {editing && editDraft ? (
                                // 1. EDIT MODE
                                <div className="question-edit-form">
                                  <label>
                                    Question {q.questionNumber} Text
                                    <textarea
                                      rows={4}
                                      value={editDraft.question}
                                      onChange={(e) =>
                                        setEditDraft((p) => ({
                                          ...p,
                                          question: e.target.value,
                                        }))
                                      }
                                    />
                                  </label>

                                  <label>
                                    Question HTML (advanced formatting)
                                    <textarea
                                      rows={7}
                                      spellCheck={false}
                                      value={editDraft.questionHtml}
                                      placeholder="Example: <p>Question with <strong>bold</strong> text</p>"
                                      onChange={(e) =>
                                        setEditDraft((previous) => ({
                                          ...previous,
                                          questionHtml: e.target.value,
                                        }))
                                      }
                                    />
                                    <small>
                                      Supports basic HTML formatting. Scripts,
                                      styles, embedded images and unsafe
                                      elements are removed when saved. Manage
                                      question images using the image controls
                                      below.
                                    </small>
                                  </label>

                                  <label>
                                    Subject
                                    <select
                                      value={editDraft.subject}
                                      onChange={(e) =>
                                        setEditDraft((previous) => ({
                                          ...previous,
                                          subject: e.target.value,
                                          topic: "",
                                        }))
                                      }
                                    >
                                      <option value="">Select subject</option>
                                      {subjects.map((value) => (
                                        <option key={value} value={value}>
                                          {value}
                                        </option>
                                      ))}
                                      {/* <option value="__new__">
                                      + Create new subject…
                                    </option> */}
                                    </select>
                                  </label>

                                  <label>
                                    Topic / tag
                                    <select
                                      value={editDraft.topic}
                                      onChange={(e) => {
                                        const value = e.target.value;

                                        if (value === "__new__") {
                                          const newTopic = window.prompt(
                                            "Enter a new topic name:",
                                          );
                                          if (!newTopic?.trim()) return;

                                          const normalized = newTopic.trim();
                                          const existing = availableTopics.find(
                                            (t) =>
                                              t.toLowerCase() ===
                                              normalized.toLowerCase(),
                                          );

                                          setEditDraft((previous) => ({
                                            ...previous,
                                            topic: existing || normalized,
                                          }));
                                          return;
                                        }

                                        setEditDraft((previous) => ({
                                          ...previous,
                                          topic: value,
                                        }));
                                      }}
                                    >
                                      <option value="">Select topic</option>

                                      {editTopics.map((value) => (
                                        <option key={value} value={value}>
                                          {value}
                                        </option>
                                      ))}

                                      {/* <option value="__new__">
                                      + Create new topic…
                                    </option> */}
                                    </select>
                                  </label>
                                  {/* Question image: add, replace, remove, or mark as not required */}
                                  {(() => {
                                    const currentPath = q.questionImage
                                      ? normalizePath(q.questionImage)
                                      : "";
                                    const currentSrc = currentPath
                                      ? imageUrls[
                                          `${q.paperId}::${currentPath}`
                                        ]
                                      : null;
                                    const previewSrc =
                                      editImagePreviewUrls.question ||
                                      currentSrc;
                                    const imageRemoved =
                                      editDraft.questionImageRemoved ||
                                      editDraft.questionImageNotRequired;

                                    return (
                                      <div className="edit-image-section">
                                        <h4>
                                          Question image{" "}
                                          <span className="edit-image-hint">
                                            (optional when not needed)
                                          </span>
                                        </h4>
                                        {previewSrc && !imageRemoved && (
                                          <img
                                            className="edit-image-preview"
                                            src={previewSrc}
                                            alt={`Question ${q.questionNumber} image preview`}
                                          />
                                        )}
                                        {currentPath &&
                                          !currentSrc &&
                                          !editDraft.questionImageFile &&
                                          !imageRemoved && (
                                            <p
                                              className="edit-image-warning"
                                              role="status"
                                            >
                                              Stored image is missing. Upload a
                                              replacement or remove the
                                              reference.
                                            </p>
                                          )}
                                        <label>
                                          Image path / filename
                                          <input
                                            value={editDraft.questionImagePath}
                                            disabled={imageRemoved}
                                            onChange={(e) =>
                                              setEditDraft((p) => ({
                                                ...p,
                                                questionImagePath:
                                                  e.target.value,
                                                questionImageRemoved: false,
                                              }))
                                            }
                                            placeholder={`images/q${q.questionNumber}-question.png`}
                                          />
                                        </label>
                                        <label>
                                          {currentPath && !imageRemoved
                                            ? "Add / replace question image"
                                            : "Add question image (optional)"}
                                          <input
                                            type="file"
                                            accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,image/svg+xml"
                                            onChange={(e) => {
                                              const file =
                                                e.target.files?.[0] || null;
                                              setEditDraft((p) => ({
                                                ...p,
                                                questionImageFile: file,
                                                questionImageRemoved: false,
                                                questionImageNotRequired: file
                                                  ? false
                                                  : p.questionImageNotRequired,
                                              }));
                                              e.target.value = "";
                                            }}
                                          />
                                        </label>
                                        {editDraft.questionImageFile && (
                                          <small>
                                            Selected:{" "}
                                            {editDraft.questionImageFile.name}
                                          </small>
                                        )}
                                        <div className="button-row edit-image-actions">
                                          {(currentPath ||
                                            editDraft.questionImageFile) &&
                                            !imageRemoved && (
                                              <button
                                                type="button"
                                                className="button outline"
                                                disabled={dbBusy}
                                                onClick={() =>
                                                  setEditDraft((p) => ({
                                                    ...p,
                                                    questionImagePath: "",
                                                    questionImageFile: null,
                                                    questionImageRemoved: true,
                                                  }))
                                                }
                                              >
                                                Remove image
                                              </button>
                                            )}
                                          <label className="edit-image-optional">
                                            <input
                                              type="checkbox"
                                              checked={Boolean(
                                                editDraft.questionImageNotRequired,
                                              )}
                                              onChange={(e) =>
                                                setEditDraft((p) => ({
                                                  ...p,
                                                  questionImageNotRequired:
                                                    e.target.checked,
                                                  questionImageRemoved:
                                                    e.target.checked,
                                                  questionImagePath: e.target
                                                    .checked
                                                    ? p.questionImagePath
                                                    : p.questionImagePath ||
                                                      q.questionImage ||
                                                      `images/q${q.questionNumber}-question.png`,
                                                  questionImageFile: e.target
                                                    .checked
                                                    ? null
                                                    : p.questionImageFile,
                                                }))
                                              }
                                            />
                                            This question does not require an
                                            image
                                          </label>
                                        </div>
                                      </div>
                                    );
                                  })()}

                                  {/* Every option can remain text or be changed to an image, and vice versa. */}
                                  <div className="question-edit-options">
                                    {editDraft.options.map((option, i) => {
                                      const imageOption = isImagePath(option);
                                      const path = imageOption
                                        ? normalizePath(option)
                                        : "";
                                      const src = path
                                        ? imageUrls[`${q.paperId}::${path}`]
                                        : null;
                                      const selectedPreview =
                                        editImagePreviewUrls[`option-${i}`];
                                      const previewSrc = selectedPreview || src;
                                      const defaultPath = `images/q${q.questionNumber}-option-${LABELS[i].toLowerCase()}.png`;

                                      return (
                                        <div
                                          className="edit-option-field"
                                          key={i}
                                        >
                                          <h4>Option {LABELS[i]}</h4>
                                          {!imageOption ? (
                                            <>
                                              <label>
                                                Option text
                                                <input
                                                  value={option}
                                                  onChange={(e) =>
                                                    setEditDraft((p) => ({
                                                      ...p,
                                                      options: p.options.map(
                                                        (v, j) =>
                                                          j === i
                                                            ? e.target.value
                                                            : v,
                                                      ),
                                                    }))
                                                  }
                                                  placeholder={`Enter option ${LABELS[i]} text`}
                                                />
                                              </label>
                                              <label>
                                                Replace text with an image
                                                (optional)
                                                <input
                                                  type="file"
                                                  accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,image/svg+xml"
                                                  onChange={(e) => {
                                                    const file =
                                                      e.target.files?.[0] ||
                                                      null;
                                                    setEditDraft((p) => ({
                                                      ...p,
                                                      options: p.options.map(
                                                        (v, j) =>
                                                          j === i
                                                            ? file
                                                              ? isImagePath(v)
                                                                ? normalizePath(
                                                                    v,
                                                                  )
                                                                : defaultPath
                                                              : v
                                                            : v,
                                                      ),
                                                      optionImageFiles: {
                                                        ...p.optionImageFiles,
                                                        [i]: file,
                                                      },
                                                    }));
                                                    e.target.value = "";
                                                  }}
                                                />
                                              </label>
                                            </>
                                          ) : (
                                            <>
                                              {previewSrc ? (
                                                <img
                                                  className="edit-image-preview option-image-preview"
                                                  src={previewSrc}
                                                  alt={`Option ${LABELS[i]} image preview`}
                                                />
                                              ) : (
                                                <p
                                                  className="edit-image-warning"
                                                  role="status"
                                                >
                                                  Missing image: {path}
                                                </p>
                                              )}
                                              <label>
                                                Image path / filename
                                                <input
                                                  value={option}
                                                  onChange={(e) =>
                                                    setEditDraft((p) => ({
                                                      ...p,
                                                      options: p.options.map(
                                                        (v, j) =>
                                                          j === i
                                                            ? e.target.value
                                                            : v,
                                                      ),
                                                    }))
                                                  }
                                                  placeholder={defaultPath}
                                                />
                                              </label>
                                              <label>
                                                Replace image
                                                <input
                                                  type="file"
                                                  accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,image/svg+xml"
                                                  onChange={(e) => {
                                                    const file =
                                                      e.target.files?.[0] ||
                                                      null;
                                                    setEditDraft((p) => ({
                                                      ...p,
                                                      optionImageFiles: {
                                                        ...p.optionImageFiles,
                                                        [i]: file,
                                                      },
                                                    }));
                                                    e.target.value = "";
                                                  }}
                                                />
                                              </label>
                                            </>
                                          )}
                                          {editDraft.optionImageFiles[i] && (
                                            <small>
                                              Selected:{" "}
                                              {
                                                editDraft.optionImageFiles[i]
                                                  .name
                                              }
                                            </small>
                                          )}
                                          {imageOption && (
                                            <button
                                              type="button"
                                              className="button outline"
                                              disabled={dbBusy}
                                              onClick={() =>
                                                setEditDraft((p) => ({
                                                  ...p,
                                                  options: p.options.map(
                                                    (v, j) =>
                                                      j === i ? "" : v,
                                                  ),
                                                  optionImageFiles: {
                                                    ...p.optionImageFiles,
                                                    [i]: null,
                                                  },
                                                }))
                                              }
                                            >
                                              Remove image / switch to text
                                            </button>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>

                                  <label>
                                    Correct answer
                                    <select
                                      value={editDraft.correctAnswerIndex ?? ""}
                                      onChange={(e) =>
                                        setEditDraft((p) => ({
                                          ...p,
                                          correctAnswerIndex:
                                            e.target.value === ""
                                              ? null
                                              : Number(e.target.value),
                                        }))
                                      }
                                    >
                                      <option value="">
                                        Unknown / needs review
                                      </option>
                                      {LABELS.map((label, i) => (
                                        <option key={label} value={i}>
                                          {label}
                                        </option>
                                      ))}
                                    </select>
                                  </label>

                                  {/* Memory trick / explanation note */}
                                  <label>
                                    Memory trick / explanation note
                                    <textarea
                                      rows={3}
                                      value={editDraft.note}
                                      onChange={(e) =>
                                        setEditDraft((p) => ({
                                          ...p,
                                          note: e.target.value,
                                        }))
                                      }
                                      placeholder="Shortcut, mnemonic, explanation, or formula..."
                                    />
                                  </label>

                                  {/* Verification is explicit and validation still runs before saving. */}
                                  <label className="edit-verify-row">
                                    <input
                                      type="checkbox"
                                      checked={editDraft.verified}
                                      onChange={(e) =>
                                        setEditDraft((p) => ({
                                          ...p,
                                          verified: e.target.checked,
                                        }))
                                      }
                                    />
                                    I verified the question, all four options,
                                    the correct answer, and any required images.
                                  </label>

                                  <div className="button-row">
                                    <button
                                      className="button primary"
                                      disabled={dbBusy}
                                      onClick={() => saveQuestionEdits(q)}
                                    >
                                      Save changes
                                    </button>

                                    <button
                                      className="button outline"
                                      disabled={dbBusy}
                                      onClick={() => {
                                        setEditingQuestionId(null);
                                        setEditDraft(null);
                                      }}
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              ) : expandedQuestionId === q.id ? (
                                // 2. EXPANDED MODE
                                <div className="question-detail-panel">
                                  <div className="question-detail-heading">
                                    <strong>
                                      Question {getDisplayQuestionNumber(q)} ·
                                      Full details
                                    </strong>
                                    <button
                                      type="button"
                                      className="icon-button"
                                      onClick={() =>
                                        setExpandedQuestionId(null)
                                      }
                                      aria-label="Close question details"
                                    >
                                      <X size={16} />
                                    </button>
                                  </div>
                                  {renderBilingualToggle(q)}
                                  {languageView(q).showEn && (
                                    <>
                                      {languageView(q).showGu && (
                                        <div className="bilingual-lang-badge">
                                          English
                                        </div>
                                      )}
                                      {q.questionHtml ? (
                                        <div
                                          className="question-detail-stem question-detail-rich-html"
                                          dangerouslySetInnerHTML={{
                                            __html: sanitizeQuestionHtml(
                                              q.questionHtml,
                                            ),
                                          }}
                                        />
                                      ) : q.question ? (
                                        <div className="question-detail-stem">
                                          {q.question}
                                        </div>
                                      ) : !q.questionImage &&
                                        !(q.comprehensionImages || [])
                                          .length ? (
                                        <div className="question-detail-stem">
                                          Question text is not available in the
                                          source.
                                        </div>
                                      ) : null}
                                      {q.comprehension && (
                                        <div className="question-passage">
                                          <strong>Passage</strong>
                                          <div>{q.comprehension}</div>
                                          {(q.comprehensionImages || []).map(
                                            (path, imageIndex) =>
                                              renderImage(
                                                path,
                                                `Passage figure ${imageIndex + 1}`,
                                                "question-image",
                                                q.paperId,
                                              ),
                                          )}
                                        </div>
                                      )}
                                      {q.questionImage &&
                                        renderImage(
                                          q.questionImage,
                                          `Question ${getDisplayQuestionNumber(q)}`,
                                          "question-image",
                                          q.paperId,
                                        )}
                                      {(!q.source?.hasQuestionSnapshot
                                        ? (q.questionImages || []).filter(
                                            (path) => path !== q.questionImage,
                                          )
                                        : []
                                      ).map((path, imageIndex) =>
                                        renderImage(
                                          path,
                                          `Question ${getDisplayQuestionNumber(q)} figure ${imageIndex + 1}`,
                                          "question-image",
                                          q.paperId,
                                        ),
                                      )}
                                      <div className="question-detail-options">
                                        {(q.options || []).map(
                                          (option, optionIndex) => {
                                            const optionImage =
                                              isImagePath(option);
                                            const extraImage =
                                              q.optionImageSources?.[
                                                optionIndex
                                              ];
                                            return (
                                              <div
                                                className="question-detail-option"
                                                key={`${q.id}-detail-${optionIndex}`}
                                              >
                                                <span className="option-label">
                                                  {LABELS[optionIndex]}
                                                </span>
                                                <div>
                                                  {optionImage ? (
                                                    renderImage(
                                                      option,
                                                      `Option ${LABELS[optionIndex]}`,
                                                      "option-image",
                                                      q.paperId,
                                                    )
                                                  ) : (
                                                    <span>
                                                      {option ||
                                                        "Option unavailable"}
                                                    </span>
                                                  )}
                                                  {extraImage &&
                                                    renderImage(
                                                      extraImage,
                                                      `Option ${LABELS[optionIndex]} image`,
                                                      "option-image",
                                                      q.paperId,
                                                    )}
                                                </div>
                                                {q.correctAnswerIndex ===
                                                  optionIndex && (
                                                  <span className="detail-answer-tag">
                                                    KEY
                                                  </span>
                                                )}
                                                {q.source
                                                  ?.originalChosenOptionIndex ===
                                                  optionIndex && (
                                                  <span className="detail-choice-tag">
                                                    SEL
                                                  </span>
                                                )}
                                              </div>
                                            );
                                          },
                                        )}
                                      </div>
                                    </>
                                  )}
                                  {languageView(q).showGu && (
                                    <div className="question-detail-gu">
                                      {languageView(q).showEn && (
                                        <div
                                          className="bilingual-lang-badge"
                                          lang="gu"
                                        >
                                          ગુજરાતી
                                        </div>
                                      )}
                                      {renderGujaratiStem(q, { review: true })}
                                      <div className="question-detail-options">
                                        {LABELS.map((label, optionIndex) => (
                                          <div
                                            className="question-detail-option"
                                            key={`${q.id}-detail-gu-${optionIndex}`}
                                          >
                                            <span className="option-label">
                                              {label}
                                            </span>
                                            <div>
                                              {renderGujaratiOption(
                                                q,
                                                optionIndex,
                                                { review: true },
                                              )}
                                            </div>
                                            {q.correctAnswerIndex ===
                                              optionIndex && (
                                              <span className="detail-answer-tag">
                                                KEY
                                              </span>
                                            )}
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}
                                  <div className="question-detail-meta">
                                    <span>
                                      <b>Subject:</b>{" "}
                                      {q.subject || "Not provided"}
                                    </span>
                                    <span>
                                      <b>Topic:</b> {q.topic || "Not provided"}
                                    </span>
                                    <span>
                                      <b>Language:</b>{" "}
                                      {isBilingual(q)
                                        ? "English + Gujarati"
                                        : q.questionLang === "gu"
                                          ? "Gujarati"
                                          : "English"}
                                    </span>
                                    <span>
                                      <b>Response status:</b>{" "}
                                      {q.source?.originalStatus ||
                                        "Not provided"}
                                    </span>
                                    <span>
                                      <b>Candidate choice:</b>{" "}
                                      {Number.isInteger(
                                        q.source?.originalChosenOptionIndex,
                                      )
                                        ? LABELS[
                                            q.source.originalChosenOptionIndex
                                          ]
                                        : "Not answered / not recorded"}
                                    </span>
                                    {/* <span>
                                    <b>Source question ID:</b>{" "}
                                    {q.source?.questionId || "Not provided"}
                                  </span>
                                  <span>
                                    <b>Answer key:</b>{" "}
                                    {q.answerValidation ===
                                    "source-key-verified"
                                      ? "Verified from official green marker"
                                      : "Not verified"}
                                  </span> */}
                                  </div>
                                  {(q.notes || state.note) && (
                                    <div className="question-detail-note">
                                      <b>Note:</b> {q.notes || state.note}
                                    </div>
                                  )}
                                  {(() => {
                                    const hasQuestionText =
                                      typeof q.question === "string" &&
                                      q.question.trim().length > 0;

                                    const hasQuestionImage =
                                      (typeof q.questionImage === "string" &&
                                        q.questionImage.trim().length > 0) ||
                                      (Array.isArray(q.questionImages) &&
                                        q.questionImages.some(
                                          (image) =>
                                            typeof image === "string" &&
                                            image.trim().length > 0,
                                        )) ||
                                      (Array.isArray(q.comprehensionImages) &&
                                        q.comprehensionImages.length > 0);

                                    const checks = [
                                      {
                                        label: "Question stem",
                                        passed:
                                          hasQuestionText || hasQuestionImage,
                                        detail: hasQuestionText
                                          ? "Text available"
                                          : hasQuestionImage
                                            ? "Image-based question"
                                            : "Neither text nor image found",
                                      },
                                      {
                                        label: "Four options",
                                        passed:
                                          Array.isArray(q.options) &&
                                          q.options.length === 4 &&
                                          q.options.every((option) =>
                                            String(option || "").trim(),
                                          ),
                                        detail: `${q.options?.filter((option) => String(option || "").trim()).length || 0}/4 available`,
                                      },
                                      ...(isBilingual(q)
                                        ? [
                                            {
                                              label: "Gujarati version",
                                              passed:
                                                Boolean(
                                                  (
                                                    q.question_guj_text || ""
                                                  ).trim() ||
                                                  q.question_guj_image,
                                                ) &&
                                                LABELS.every(
                                                  (_, i) =>
                                                    (
                                                      q.options_guj_text?.[i] ||
                                                      ""
                                                    ).trim() ||
                                                    q
                                                      .option_guj_image_sources?.[
                                                      i
                                                    ],
                                                ),
                                              detail:
                                                "Gujarati question and all four options",
                                            },
                                          ]
                                        : []),
                                      {
                                        label: "Answer key",
                                        passed:
                                          Number.isInteger(
                                            q.correctAnswerIndex,
                                          ) &&
                                          q.correctAnswerIndex >= 0 &&
                                          q.correctAnswerIndex < 4,
                                        detail: Number.isInteger(
                                          q.correctAnswerIndex,
                                        )
                                          ? `Option ${LABELS[q.correctAnswerIndex]}`
                                          : "Missing or invalid",
                                      },
                                      {
                                        label: "Visual review",
                                        passed: !q.visualReviewNeeded,
                                        detail: q.visualReviewNeeded
                                          ? "Review required"
                                          : "No flag",
                                      },
                                      {
                                        label: "Practice ready",
                                        passed: q.practiceReady === true,
                                        detail: String(q.practiceReady),
                                      },
                                      {
                                        label: "Review reasons",
                                        passed: !q.reviewReasons?.length,
                                        detail: q.reviewReasons?.length
                                          ? q.reviewReasons.join("; ")
                                          : "None recorded",
                                      },
                                    ];
                                    const failedChecks = checks.filter(
                                      (check) => !check.passed,
                                    );

                                    return (
                                      failedChecks.length > 0 && (
                                        <div className="validation-diagnostics">
                                          <strong className="validation-diagnostics-title">
                                            Question validation diagnostics{" "}
                                            <span className="validation-failure-count">
                                              {failedChecks.length} issue
                                              {failedChecks.length !== 1
                                                ? "s"
                                                : ""}
                                            </span>
                                          </strong>

                                          <div className="validation-checks">
                                            {failedChecks.map((check) => (
                                              <div
                                                key={check.label}
                                                className="validation-check check-failed"
                                              >
                                                <span className="validation-check-icon">
                                                  ✕
                                                </span>

                                                <div className="validation-check-content">
                                                  <strong>{check.label}</strong>
                                                  <span>{check.detail}</span>
                                                </div>
                                              </div>
                                            ))}
                                          </div>
                                        </div>
                                      )
                                    );
                                  })()}
                                  <div className="button-row question-detail-actions">
                                    <button
                                      className="button primary"
                                      onClick={() => startEditingQuestion(q)}
                                      disabled={dbBusy}
                                    >
                                      Edit question
                                    </button>
                                    <button
                                      className="button outline"
                                      onClick={() =>
                                        setExpandedQuestionId(null)
                                      }
                                    >
                                      Close details
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                // 3. NORMAL MODE
                                <>
                                  <div className="coverage-question-main">
                                    <span className="coverage-q-number">
                                      Q{getDisplayQuestionNumber(q)}
                                    </span>
                                    <div className="coverage-q-copy">
                                      <strong>
                                        {(
                                          q.question ||
                                          (q.questionImage ||
                                          (Array.isArray(q.questionImages) &&
                                            q.questionImages.length > 0) ||
                                          (Array.isArray(
                                            q.comprehensionImages,
                                          ) &&
                                            q.comprehensionImages.length > 0)
                                            ? `Image-based question — ${q.id}`
                                            : `Question text missing — ${q.id}`)
                                        )
                                          .replace(/\s+/g, " ")
                                          .slice(0, 450)}
                                        {(q.question || "").length > 450 && "…"}
                                      </strong>
                                      {q.questionImage && (
                                        <div className="source-image-wrap">
                                          {renderImage(
                                            q.questionImage,
                                            `Question ${getDisplayQuestionNumber(q)}`,
                                            "question-image",
                                            q.paperId,
                                          )}
                                        </div>
                                      )}
                                      <small>
                                        {q.subject || "Unclassified"} ·{" "}
                                        {q.topic || "Unclassified"}
                                      </small>
                                      <div className="tags compact">
                                        <span
                                          className={
                                            state.attempts.length
                                              ? "tag-covered"
                                              : "tag-uncovered"
                                          }
                                        >
                                          {questionStatus(q, progress)}
                                        </span>
                                        {q.visualReviewNeeded && (
                                          <span className="tag-warning">
                                            Visual/source review
                                          </span>
                                        )}
                                        {!ready && (
                                          <span className="tag-warning">
                                            Not practice-ready
                                          </span>
                                        )}
                                        {state.marked && (
                                          <span>Marked for review</span>
                                        )}
                                        {state.attempts.some(
                                          (a) => !a.correct,
                                        ) && (
                                          <span className="tag-error">
                                            Wrong attempt
                                          </span>
                                        )}
                                        {/* {q.answerValidation ===
                                        "source-key-verified" && (
                                        <span className="tag-covered">
                                          Key verified
                                        </span>
                                      )} */}
                                        {q.answerValidation ===
                                          "source-key-unverified" && (
                                          <span className="tag-warning">
                                            Key unverified
                                          </span>
                                        )}
                                      </div>
                                      {q.reviewReasons?.length > 0 && (
                                        <small className="source-small">
                                          {q.reviewReasons.join("; ")}
                                        </small>
                                      )}
                                      {q.notes && (
                                        <small className="saved-note">
                                          {q.notes}
                                        </small>
                                      )}
                                    </div>
                                  </div>
                                  <div className="coverage-buttons">
                                    <button
                                      className="button outline coverage-open-button"
                                      onClick={() => startEditingQuestion(q)}
                                      disabled={dbBusy}
                                    >
                                      Edit
                                    </button>
                                    <button
                                      className="button outline coverage-open-button"
                                      onClick={() => openCoverageQuestion(q)}
                                      aria-expanded={false}
                                    >
                                      Open
                                    </button>
                                  </div>
                                </>
                              )}
                            </div>
                          );
                        })}
                        {coverageQuestions.length === 0 && (
                          <div className="empty-list">
                            No questions match this paper, status, and search.
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </>
              )}
            </section>

            <section className="panel coverage-panel">
              <h2>Topic coverage</h2>
              {!statsByTopic.length ? (
                <p className="section-subtitle">
                  Topic statistics will appear after importing questions.
                </p>
              ) : (
                <div className="topic-list">
                  {statsByTopic.map(([name, s]) => (
                    <div className="topic-row" key={name}>
                      <div>
                        <span>{name}</span>
                        <small>
                          {s.attempted}/{s.total} covered · {s.wrong} with
                          errors · {s.marked} marked
                        </small>
                      </div>
                      <div className="mini-progress">
                        <span
                          style={{
                            width: `${s.total ? (s.attempted / s.total) * 100 : 0}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </section>
        </main>
      )}
      {examOpen && (
        <ExamExperience
          questions={bank}
          papers={paperRecords}
          imageUrls={imageUrls}
          onSavePaperSettings={savePaperExamSettings}
          reviewAttempt={reviewAttempt}
          onClose={() => {
            setExamOpen(false);
            if (reviewAttempt) setAnalyticsOpen(true);
            setReviewAttempt(null);
          }}
        />
      )}
      <footer>
        PYQ Tracker · Local-first · Missing or incomplete questions remain
        visible for review and are excluded from practice.
      </footer>
    </div>
  );
}
export default App;
