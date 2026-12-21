import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  addCategory,
  applyQuestionTags,
  createPaper,
  db,
  deleteCategory,
  deleteExamAttempt,
  clearExamHistory,
  deletePaper,
  deleteQuestion,
  importPapers,
  initializeDatabase,
  loadLibrary,
  renameCategory,
  saveQuestionWithImages,
  setQuestionNotes,
  setQuestionStarred,
  updatePaper,
  deleteAllData,
} from "../db.js";
import { invalidateImages } from "../lib/imageStore.js";
import {
  isQuestionReady,
  paperTitle,
  sortByNumber,
  summariseQuestions,
} from "../lib/schema.js";
import { isBilingual, paperLanguages } from "../lib/language.js";

const LibraryContext = createContext(null);

export function useLibrary() {
  const value = useContext(LibraryContext);
  if (!value)
    throw new Error("useLibrary must be used inside <LibraryProvider>.");
  return value;
}

const EMPTY = {
  papers: [],
  questions: [],
  categories: [],
  questionStats: new Map(),
  paperStats: new Map(),
};

export function LibraryProvider({ children, onMigrated }) {
  const [data, setData] = useState(EMPTY);
  const [status, setStatus] = useState({ ready: false, error: "" });

  const reload = useCallback(async () => {
    setData(await loadLibrary());
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const migration = await initializeDatabase();
        const library = await loadLibrary();
        if (cancelled) return;
        setData(library);
        setStatus({ ready: true, error: "" });
        if (migration.migrated) onMigrated?.(migration.migrated);
      } catch (error) {
        if (!cancelled)
          setStatus({
            ready: true,
            error: error?.message || "Could not open the local database.",
          });
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---- derived views ---- */
  const questionsByPaper = useMemo(() => {
    const map = new Map();
    for (const q of data.questions) {
      if (!map.has(q.paperId)) map.set(q.paperId, []);
      map.get(q.paperId).push(q);
    }
    for (const [id, list] of map) map.set(id, sortByNumber(list));
    return map;
  }, [data.questions]);

  const paperList = useMemo(
    () =>
      data.papers
        .map((paper) => {
          const questions = questionsByPaper.get(paper.id) || [];
          const summary = summariseQuestions(questions);
          const attempts = data.paperStats.get(paper.id) || {
            attempts: 0,
            best: null,
            last: null,
          };
          return {
            ...paper,
            displayTitle: paperTitle(paper),
            ...summary,
            languages: paperLanguages(questions),
            bilingual: isBilingual(questions),
            attemptStats: attempts,
          };
        })
        .sort((a, b) =>
          String(b.createdAt || "").localeCompare(String(a.createdAt || "")),
        ),
    [data.papers, questionsByPaper, data.paperStats],
  );

  const subjects = useMemo(() => {
    const names = new Set(
      data.categories.filter((c) => c.type === "subject").map((c) => c.name),
    );
    data.questions.forEach((q) => q.subject && names.add(q.subject));
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [data.categories, data.questions]);

  const topicsBySubject = useMemo(() => {
    const map = new Map();
    const add = (subject, topic) => {
      if (!subject || !topic) return;
      if (!map.has(subject)) map.set(subject, new Set());
      map.get(subject).add(topic);
    };
    data.categories
      .filter((c) => c.type === "topic")
      .forEach((c) => add(c.parentId, c.name));
    data.questions.forEach((q) => add(q.subject, q.topic));
    return new Map(
      [...map].map(([subject, set]) => [
        subject,
        [...set].sort((a, b) => a.localeCompare(b)),
      ]),
    );
  }, [data.categories, data.questions]);

  const readyCount = useMemo(
    () => data.questions.filter(isQuestionReady).length,
    [data.questions],
  );

  /* ---- actions ---- */
  const refreshMeta = useCallback(async () => {
    const [papers, categories] = await Promise.all([
      db.papers.toArray(),
      db.categories.toArray(),
    ]);
    setData((d) => ({ ...d, papers, categories }));
  }, []);

  const actions = useMemo(
    () => ({
      reload,

      async createPaper(record) {
        const paper = await createPaper(record);
        await refreshMeta();
        return paper;
      },
      async updatePaper(id, patch) {
        const paper = await updatePaper(id, patch);
        setData((d) => ({
          ...d,
          papers: d.papers.map((p) => (p.id === id ? paper : p)),
        }));
        return paper;
      },
      async deletePaper(id, options) {
        await deletePaper(id, options);
        invalidateImages(id);
        await reload();
      },
      async importDraft(
        draft,
        { conflict = "skip", includeHistory = true } = {},
      ) {
        const result = await importPapers({
          papers: draft.papers,
          questions: draft.questions,
          imageEntries: draft.imageEntries,
          categories: draft.categories,
          attempts: includeHistory ? draft.attempts : [],
          attemptAnswers: includeHistory ? draft.attemptAnswers : [],
          conflict,
        });
        result.importedPapers.forEach(invalidateImages);
        await reload();
        return result;
      },

      async saveQuestion(question, imageEntries = []) {
        const saved = await saveQuestionWithImages(question, imageEntries);
        const [papers, categories] = await Promise.all([
          db.papers.toArray(),
          db.categories.toArray(),
        ]);
        setData((d) => ({
          ...d,
          papers,
          categories,
          questions: d.questions.some((q) => q.id === saved.id)
            ? d.questions.map((q) => (q.id === saved.id ? saved : q))
            : [...d.questions, saved],
        }));
        return saved;
      },
      async deleteQuestion(id) {
        await deleteQuestion(id);
        const papers = await db.papers.toArray();
        setData((d) => ({
          ...d,
          papers,
          questions: d.questions.filter((q) => q.id !== id),
        }));
      },
      async tagQuestions(updates) {
        const saved = await applyQuestionTags(updates);
        const byId = new Map(saved.map((q) => [q.id, q]));
        const categories = await db.categories.toArray();
        setData((d) => ({
          ...d,
          categories,
          questions: d.questions.map((q) => byId.get(q.id) || q),
        }));
        return saved.length;
      },
      async updateNotes(question, notes) {
        const saved = await setQuestionNotes(question.id, notes);
        setData((d) => ({
          ...d,
          questions: d.questions.map((q) =>
            q.id === question.id ? { ...q, notes: saved } : q,
          ),
        }));
        return saved;
      },
      async toggleStar(question) {
        const starred = !question.starred;
        await setQuestionStarred(question.id, starred);
        setData((d) => ({
          ...d,
          questions: d.questions.map((q) =>
            q.id === question.id ? { ...q, starred } : q,
          ),
        }));
        return starred;
      },

      async addCategory(type, name, parent) {
        const result = await addCategory(type, name, parent);
        await refreshMeta();
        return result;
      },
      async renameCategory(id, name) {
        const result = await renameCategory(id, name);
        await reload();
        return result;
      },
      async deleteCategory(id, options) {
        const result = await deleteCategory(id, options);
        await reload();
        return result;
      },

      async deleteAttempt(id) {
        await deleteExamAttempt(id);
        await reload();
      },
      async clearHistory() {
        await clearExamHistory();
        await reload();
      },
      async deleteEverything() {
        await deleteAllData();
        await reload();
      },
    }),
    [reload, refreshMeta],
  );

  const value = useMemo(
    () => ({
      ...status,
      ...data,
      questionsByPaper,
      paperList,
      subjects,
      topicsBySubject,
      readyCount,
      ...actions,
    }),
    [
      status,
      data,
      questionsByPaper,
      paperList,
      subjects,
      topicsBySubject,
      readyCount,
      actions,
    ],
  );

  return (
    <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>
  );
}
