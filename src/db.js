// src/db.js — the only module that talks to IndexedDB.
import Dexie from "dexie";
import { DB_NAME, LEGACY_PROGRESS_KEY } from "./lib/constants.js";
import { localImageRefs, normalizeImagePath, paperTitle } from "./lib/schema.js";

export const db = new Dexie(DB_NAME);

db.version(1).stores({
  questions: "id, paperId, subject, topic, questionNumber",
  papers: "id, date",
});
db.version(2).stores({
  questions: "id, paperId, subject, topic, questionNumber",
  papers: "id, date",
  images: "[paperId+path], paperId, path",
});
db.version(3).stores({
  questions: "id, paperId, subject, topic, questionNumber",
  papers: "id, date",
  images: "[paperId+path], paperId, path",
  categories: "++id, type, parentId, name",
});
db.version(4).stores({
  questions: "id, paperId, subject, topic, questionNumber",
  papers: "id, date",
  images: "[paperId+path], paperId, path",
  categories: "++id, type, parentId, name",
  testAttempts: "id, type, paperId, startedAt, submittedAt, status",
  testAttemptAnswers: "id, attemptId, questionId, paperId, [attemptId+questionId], isAttempted",
});
// Version 5 (additive): ordered per-paper reads, paper creation date, and a backfill of the
// fields the shared question renderer and the paper library rely on. Nothing is removed.
db.version(5)
  .stores({
    questions: "id, paperId, subject, topic, questionNumber, [paperId+questionNumber]",
    papers: "id, date, createdAt",
    images: "[paperId+path], paperId, path",
    categories: "++id, type, parentId, name",
    testAttempts: "id, type, paperId, startedAt, submittedAt, status",
    testAttemptAnswers: "id, attemptId, questionId, paperId, [attemptId+questionId], isAttempted",
  })
  .upgrade(async (tx) => {
    const now = new Date().toISOString();
    await tx
      .table("papers")
      .toCollection()
      .modify((paper) => {
        if (!paper.createdAt) paper.createdAt = now;
        if (!paper.title) paper.title = paperTitle(paper);
      });
    await tx
      .table("questions")
      .toCollection()
      .modify((q) => {
        if (!Array.isArray(q.questionImages)) q.questionImages = q.questionImage ? [q.questionImage] : [];
        if (!Array.isArray(q.optionHtml)) q.optionHtml = ["", "", "", ""];
        if (!Array.isArray(q.optionImageSources)) q.optionImageSources = [null, null, null, null];
        if (!Array.isArray(q.comprehensionImages)) q.comprehensionImages = [];
        if (typeof q.starred !== "boolean") q.starred = false;
      });
  });

const lower = (value) => String(value ?? "").trim().toLowerCase();

/* ------------------------------------------------------------------ */
/* Categories (subjects & topics)                                      */
/* ------------------------------------------------------------------ */

/**
 * Make question subject/topic strings match the master list's spelling (case-insensitive) and
 * create any category that is missing. Mutates the given questions. Runs inside a transaction.
 */
async function ensureCategories(questions, extraCategories = []) {
  const existing = await db.categories.toArray();
  const subjects = new Map();
  const topics = new Map();
  for (const c of existing) {
    if (c.type === "subject") subjects.set(lower(c.name), c.name);
    else topics.set(`${lower(c.parentId)}::${lower(c.name)}`, c.name);
  }
  const additions = [];
  const canonSubject = (value) => {
    const name = String(value ?? "").trim();
    if (!name) return "";
    const key = lower(name);
    if (!subjects.has(key)) {
      subjects.set(key, name);
      additions.push({ type: "subject", parentId: "", name });
    }
    return subjects.get(key);
  };
  const canonTopic = (subject, value) => {
    const name = String(value ?? "").trim();
    if (!name || !subject) return name;
    const key = `${lower(subject)}::${lower(name)}`;
    if (!topics.has(key)) {
      topics.set(key, name);
      additions.push({ type: "topic", parentId: subject, name });
    }
    return topics.get(key);
  };
  for (const category of extraCategories) {
    if (category?.type === "subject") canonSubject(category.name);
    else if (category?.type === "topic") canonTopic(canonSubject(category.parentId), category.name);
  }
  for (const q of questions) {
    q.subject = canonSubject(q.subject);
    q.topic = canonTopic(q.subject, q.topic);
  }
  if (additions.length) await db.categories.bulkAdd(additions);
}

export async function addCategory(type, name, parentName = "") {
  const cleanName = String(name || "").trim();
  const parent = type === "topic" ? String(parentName || "").trim() : "";
  if (!["subject", "topic"].includes(type)) throw new Error("Invalid category type.");
  if (!cleanName) throw new Error(`Enter a ${type} name.`);
  if (type === "topic" && !parent) throw new Error("Select a subject before adding a topic.");

  return db.transaction("rw", db.categories, async () => {
    const records = await db.categories.toArray();
    const existing = records.find(
      (item) =>
        item.type === type &&
        lower(item.parentId) === lower(parent) &&
        lower(item.name) === lower(cleanName),
    );
    if (existing) return { category: existing, created: false };
    const id = await db.categories.add({ type, parentId: parent, name: cleanName });
    return { category: { id, type, parentId: parent, name: cleanName }, created: true };
  });
}

export async function renameCategory(id, newName) {
  const name = String(newName || "").trim();
  if (!name) throw new Error("Enter a name.");
  return db.transaction("rw", db.categories, db.questions, async () => {
    const category = await db.categories.get(id);
    if (!category) throw new Error("This category no longer exists.");
    if (category.name === name) return { merged: false, affected: 0 };
    const all = await db.categories.toArray();
    const clash = all.find(
      (c) =>
        c.id !== category.id &&
        c.type === category.type &&
        lower(c.parentId) === lower(category.parentId) &&
        lower(c.name) === lower(name),
    );
    let affected = 0;

    if (category.type === "subject") {
      const target = clash ? clash.name : name;
      const children = all.filter((c) => c.type === "topic" && lower(c.parentId) === lower(category.name));
      for (const child of children) {
        const duplicate =
          clash &&
          all.some(
            (c) =>
              c.type === "topic" && lower(c.parentId) === lower(clash.name) && lower(c.name) === lower(child.name),
          );
        if (duplicate) await db.categories.delete(child.id);
        else await db.categories.update(child.id, { parentId: target });
      }
      affected = await db.questions
        .toCollection()
        .filter((q) => lower(q.subject) === lower(category.name))
        .modify((q) => {
          q.subject = target;
        });
      if (clash) await db.categories.delete(category.id);
      else await db.categories.update(category.id, { name });
    } else {
      const target = clash ? clash.name : name;
      affected = await db.questions
        .toCollection()
        .filter((q) => lower(q.subject) === lower(category.parentId) && lower(q.topic) === lower(category.name))
        .modify((q) => {
          q.topic = target;
        });
      if (clash) await db.categories.delete(category.id);
      else await db.categories.update(category.id, { name });
    }
    return { merged: Boolean(clash), affected };
  });
}

/**
 * Delete a subject or topic.
 * Subject: moveTo (existing subject name) re-homes its questions and topics; otherwise the
 *          questions become unclassified and its topics are removed.
 * Topic:   its questions keep their subject and lose the topic.
 */
export async function deleteCategory(id, { moveTo = "" } = {}) {
  return db.transaction("rw", db.categories, db.questions, async () => {
    const category = await db.categories.get(id);
    if (!category) return { affected: 0 };
    const all = await db.categories.toArray();
    let affected = 0;

    if (category.type === "topic") {
      affected = await db.questions
        .toCollection()
        .filter((q) => lower(q.subject) === lower(category.parentId) && lower(q.topic) === lower(category.name))
        .modify((q) => {
          q.topic = "";
        });
    } else {
      const children = all.filter((c) => c.type === "topic" && lower(c.parentId) === lower(category.name));
      if (moveTo) {
        const target = all.find((c) => c.type === "subject" && c.id !== id && lower(c.name) === lower(moveTo));
        if (!target) throw new Error("Choose an existing subject to move the questions to.");
        for (const child of children) {
          const duplicate = all.some(
            (c) => c.type === "topic" && lower(c.parentId) === lower(target.name) && lower(c.name) === lower(child.name),
          );
          if (duplicate) await db.categories.delete(child.id);
          else await db.categories.update(child.id, { parentId: target.name });
        }
        affected = await db.questions
          .toCollection()
          .filter((q) => lower(q.subject) === lower(category.name))
          .modify((q) => {
            q.subject = target.name;
          });
      } else {
        for (const child of children) await db.categories.delete(child.id);
        affected = await db.questions
          .toCollection()
          .filter((q) => lower(q.subject) === lower(category.name))
          .modify((q) => {
            q.subject = "";
            q.topic = "";
          });
      }
    }
    await db.categories.delete(id);
    return { affected };
  });
}

/* ------------------------------------------------------------------ */
/* Startup, one-time migrations, bulk reads                            */
/* ------------------------------------------------------------------ */

/**
 * Practice sessions were removed. Carry the only durable parts of that store across:
 * notes become the question's explanation and "marked for review" becomes a star.
 */
async function migrateLegacyProgress() {
  let raw;
  try {
    raw = localStorage.getItem(LEGACY_PROGRESS_KEY);
  } catch {
    return { migrated: 0 };
  }
  if (!raw) return { migrated: 0 };
  let progress;
  try {
    progress = JSON.parse(raw);
  } catch {
    progress = null;
  }
  let migrated = 0;
  if (progress && typeof progress === "object" && !Array.isArray(progress)) {
    await db.transaction("rw", db.questions, async () => {
      for (const [questionId, state] of Object.entries(progress)) {
        const note = typeof state?.note === "string" ? state.note.trim() : "";
        const marked = state?.marked === true;
        if (!note && !marked) continue;
        const q = await db.questions.get(questionId);
        if (!q) continue;
        const patch = {};
        if (note && !(q.notes || "").trim()) patch.notes = note;
        if (marked && !q.starred) patch.starred = true;
        if (Object.keys(patch).length) {
          await db.questions.update(questionId, patch);
          migrated++;
        }
      }
    });
  }
  try {
    localStorage.removeItem(LEGACY_PROGRESS_KEY);
  } catch {
    /* storage unavailable: nothing to clean up */
  }
  return { migrated };
}

export async function initializeDatabase() {
  await db.open();
  const migration = await migrateLegacyProgress();
  // Older banks were imported before the master list existed; make sure it is populated.
  await db.transaction("rw", db.categories, db.questions, async () => {
    const questions = await db.questions.toArray();
    const before = await db.categories.count();
    await ensureCategories(questions);
    const after = await db.categories.count();
    if (after !== before) {
      // Casing may have been canonicalised for legacy questions.
      await db.questions.bulkPut(questions);
    }
  });
  return migration;
}

export async function loadLibrary() {
  const [papers, questions, categories, summaries] = await Promise.all([
    db.papers.toArray(),
    db.questions.toArray(),
    db.categories.toArray(),
    getAttemptSummaries(),
  ]);
  return { papers, questions, categories, ...summaries };
}

/* ------------------------------------------------------------------ */
/* Papers                                                              */
/* ------------------------------------------------------------------ */

export async function createPaper(record) {
  const id = String(record?.id || "").trim();
  if (!id) throw new Error("A paper id is required.");
  return db.transaction("rw", db.papers, async () => {
    const all = await db.papers.toCollection().primaryKeys();
    if (all.some((existing) => lower(existing) === lower(id))) {
      throw new Error(`A paper with id "${id}" already exists.`);
    }
    const paper = {
      title: "",
      date: "",
      shift: "",
      paperFile: "",
      ...record,
      id,
      questionCount: 0,
      createdAt: record.createdAt || new Date().toISOString(),
    };
    await db.papers.add(paper);
    return paper;
  });
}

const EDITABLE_PAPER_FIELDS = ["title", "date", "shift", "paperFile", "examSettings"];

export async function updatePaper(id, patch) {
  const clean = {};
  for (const key of EDITABLE_PAPER_FIELDS) if (key in patch) clean[key] = patch[key];
  if ("title" in clean && !String(clean.title || "").trim()) throw new Error("A paper needs a title.");
  if ("title" in clean) clean.title = String(clean.title).trim();
  const updated = await db.papers.update(id, clean);
  if (!updated) throw new Error("This paper no longer exists.");
  return db.papers.get(id);
}

export async function deletePaper(paperId, { deleteAttempts = false } = {}) {
  await db.transaction(
    "rw",
    [db.questions, db.papers, db.images, db.testAttempts, db.testAttemptAnswers],
    async () => {
      await db.questions.where("paperId").equals(paperId).delete();
      await db.images.where("paperId").equals(paperId).delete();
      await db.papers.delete(paperId);
      if (deleteAttempts) {
        await db.testAttemptAnswers.where("paperId").equals(paperId).delete();
        await db.testAttempts.where("paperId").equals(paperId).delete();
      }
    },
  );
}

async function refreshPaperCount(paperId) {
  const questionCount = await db.questions.where("paperId").equals(paperId).count();
  await db.papers.update(paperId, { questionCount });
}

/* ------------------------------------------------------------------ */
/* Questions                                                           */
/* ------------------------------------------------------------------ */

async function collectGarbageImages(paperId) {
  const questions = await db.questions.where("paperId").equals(paperId).toArray();
  const referenced = new Set();
  for (const q of questions) localImageRefs(q).forEach((path) => referenced.add(path));
  const stored = await db.images.where("paperId").equals(paperId).toArray();
  const removed = [];
  for (const image of stored) {
    if (!referenced.has(normalizeImagePath(image.path))) {
      await db.images.delete([paperId, image.path]);
      removed.push(image.path);
    }
  }
  return removed;
}

/**
 * Insert or update a question together with its new image blobs, keep the master category
 * list and the paper's question count in step, and drop images nothing references any more.
 */
export async function saveQuestionWithImages(question, imageEntries = []) {
  return db.transaction(
    "rw",
    [db.questions, db.images, db.papers, db.categories],
    async () => {
      if (!(await db.papers.get(question.paperId))) throw new Error("The paper for this question no longer exists.");
      const clash = await db.questions
        .where("[paperId+questionNumber]")
        .equals([question.paperId, question.questionNumber])
        .first();
      if (clash && clash.id !== question.id) {
        throw new Error(`Question number ${question.questionNumber} is already used in this paper.`);
      }
      const record = { ...question };
      await ensureCategories([record]);
      await db.questions.put(record);
      for (const item of imageEntries) {
        const path = normalizeImagePath(item.path);
        if (!path || !item.blob) continue;
        await db.images.put({ paperId: record.paperId, path, blob: item.blob, updatedAt: new Date().toISOString() });
      }
      await collectGarbageImages(record.paperId);
      await refreshPaperCount(record.paperId);
      return record;
    },
  );
}

export async function deleteQuestion(questionId) {
  return db.transaction("rw", [db.questions, db.images, db.papers], async () => {
    const q = await db.questions.get(questionId);
    if (!q) return null;
    await db.questions.delete(questionId);
    await collectGarbageImages(q.paperId);
    await refreshPaperCount(q.paperId);
    return q;
  });
}

/**
 * Set subject/topic on many questions at once (topic tagging). Missing subjects/topics join the master list.
 * updates: [{ id, subject, topic }]. Returns the saved questions.
 */
export async function applyQuestionTags(updates) {
  return db.transaction("rw", [db.questions, db.categories], async () => {
    const ids = updates.map((u) => u.id);
    const found = await db.questions.bulkGet(ids);
    const records = [];
    found.forEach((q, i) => {
      if (!q) return;
      records.push({ ...q, subject: String(updates[i].subject ?? "").trim(), topic: String(updates[i].topic ?? "").trim() });
    });
    await ensureCategories(records);
    await db.questions.bulkPut(records);
    return records;
  });
}

export async function setQuestionStarred(questionId, starred) {
  await db.questions.update(questionId, { starred: Boolean(starred) });
}

export async function setQuestionNotes(questionId, notes) {
  const value = String(notes ?? "").trim();
  await db.questions.update(questionId, { notes: value });
  return value;
}

export async function getImageBlob(path, paperId) {
  const normalized = normalizeImagePath(path);
  if (!normalized || !paperId) return null;
  const record = await db.images.get([paperId, normalized]);
  return record?.blob || null;
}

export async function getPaperImages(paperId) {
  return db.images.where("paperId").equals(paperId).toArray();
}

/* ------------------------------------------------------------------ */
/* Import (every importer ends here)                                   */
/* ------------------------------------------------------------------ */

/**
 * Atomically add papers, their questions and images (and optionally exam history).
 * Either everything is written or nothing is.
 *
 * imageEntries: { paperId?, path, blob }. Entries without paperId are attached to every
 * imported paper whose questions reference that path (legacy ZIP layout).
 * conflict: "skip" leaves an existing paper untouched, "replace" overwrites its questions
 * and images (exam history is always kept).
 */
export async function importPapers({
  papers,
  questions,
  imageEntries = [],
  categories = [],
  attempts = [],
  attemptAnswers = [],
  conflict = "skip",
}) {
  if (!Array.isArray(papers) || !papers.length) throw new Error("There is no paper to import.");

  return db.transaction(
    "rw",
    [db.questions, db.papers, db.images, db.categories, db.testAttempts, db.testAttemptAnswers],
    async () => {
      const existingIds = await db.papers.toCollection().primaryKeys();
      const existingByLower = new Map(existingIds.map((id) => [lower(id), id]));
      const imported = [];
      const skipped = [];

      for (const paper of papers) {
        const existing = existingByLower.get(lower(paper.id));
        if (existing && conflict !== "replace") {
          skipped.push(paper.id);
          continue;
        }
        if (existing) {
          await db.questions.where("paperId").equals(existing).delete();
          await db.images.where("paperId").equals(existing).delete();
          await db.papers.delete(existing);
        }
        imported.push(paper);
      }
      const importedIds = new Set(imported.map((p) => p.id));
      const newQuestions = questions.filter((q) => importedIds.has(q.paperId));

      if (newQuestions.length) {
        const clashes = (await db.questions.bulkGet(newQuestions.map((q) => q.id))).filter(Boolean);
        if (clashes.length) {
          throw new Error(`Question id "${clashes[0].id}" already exists in paper "${clashes[0].paperId}".`);
        }
        await ensureCategories(newQuestions, categories);
        await db.questions.bulkAdd(newQuestions);
      }

      const now = new Date().toISOString();
      await db.papers.bulkAdd(
        imported.map((paper) => ({
          ...paper,
          questionCount: newQuestions.filter((q) => q.paperId === paper.id).length,
          createdAt: paper.createdAt || now,
        })),
      );

      let imageCount = 0;
      for (const entry of imageEntries) {
        const path = normalizeImagePath(entry.path);
        if (!path || !entry.blob) continue;
        const targets = entry.paperId
          ? importedIds.has(entry.paperId)
            ? [entry.paperId]
            : []
          : [...importedIds].filter((paperId) =>
            newQuestions.some((q) => q.paperId === paperId && localImageRefs(q).includes(path)),
          );
        for (const paperId of targets) {
          await db.images.put({ paperId, path, blob: entry.blob, updatedAt: now });
          imageCount++;
        }
      }

      let attemptCount = 0;
      const wantedAttempts = attempts.filter((a) => a.paperId === "custom" || importedIds.has(a.paperId) || existingByLower.has(lower(a.paperId)));
      if (wantedAttempts.length) {
        const have = new Set((await db.testAttempts.bulkGet(wantedAttempts.map((a) => a.id))).filter(Boolean).map((a) => a.id));
        const fresh = wantedAttempts.filter((a) => !have.has(a.id));
        const freshIds = new Set(fresh.map((a) => a.id));
        if (fresh.length) {
          await db.testAttempts.bulkAdd(fresh);
          const answers = attemptAnswers.filter((a) => freshIds.has(a.attemptId));
          if (answers.length) await db.testAttemptAnswers.bulkPut(answers);
          attemptCount = fresh.length;
        }
      }

      return {
        importedPapers: imported.map((p) => p.id),
        skippedPapers: skipped,
        questionCount: newQuestions.length,
        imageCount,
        attemptCount,
      };
    },
  );
}

/* ------------------------------------------------------------------ */
/* Exam history                                                        */
/* ------------------------------------------------------------------ */

/**
 * Persist one submitted exam and all its question responses atomically.
 * Idempotent by attempt id: repeated submit/restore effects cannot duplicate it.
 */
export async function saveExamAttempt(attempt, questions) {
  if (!attempt?.id || attempt.status !== "submitted") {
    throw new Error("Only a submitted exam can be saved to analytics.");
  }
  if (!Array.isArray(questions) || !questions.length) {
    throw new Error("The submitted exam has no questions to save.");
  }

  const sectionByQuestion = new Map();
  (attempt.sections || []).forEach((section) => {
    (section.questionIds || []).forEach((questionId) => sectionByQuestion.set(questionId, section.name || "General"));
  });
  const answers = questions.map((question, questionIndex) => {
    const response = attempt.answers?.[question.id] || {};
    const attempted = Number.isInteger(response.answerIndex);
    const correctAtSubmission = attempted && response.answerIndex === question.correctAnswerIndex;
    const marksAwardedAtSubmission = correctAtSubmission
      ? Number(attempt.config?.positiveMarks || 0)
      : attempted
        ? -Number(attempt.config?.negativeMarks || 0)
        : 0;
    return {
      id: `${attempt.id}::${question.id}`,
      attemptId: attempt.id,
      questionId: question.id,
      questionIndex,
      sectionName: sectionByQuestion.get(question.id) || question.subject || "General",
      paperId: attempt.paperId,
      selectedAnswerIndex: attempted ? response.answerIndex : null,
      isAttempted: attempted,
      visited: Boolean(response.visited),
      visitCount: Math.max(0, Number(response.visitCount) || 0),
      marked: Boolean(response.marked),
      timeSpentMs: Math.max(0, Math.floor(Number(response.timeSpentMs) || 0)),
      answerChangeCount: Math.max(0, Number(response.answerChangeCount) || 0),
      answerChanges: Array.isArray(response.answerChanges) ? response.answerChanges : [],
      // Fallbacks preserve the submitted result if the question is later deleted or edited.
      correctAtSubmission: attempted ? correctAtSubmission : null,
      marksAwardedAtSubmission,
    };
  });

  const startedAt = Number(attempt.startedAt) || Date.now();
  const submittedAt = Number(attempt.submittedAt) || Date.now();
  const record = {
    id: attempt.id,
    type: "exam",
    source: "pypa",
    paperId: attempt.paperId,
    status: "submitted",
    startedAt,
    submittedAt,
    durationMs: Math.max(0, submittedAt - startedAt),
    totalQuestions: answers.length,
    attemptedAtSubmission: answers.filter((a) => a.isAttempted).length,
    correctAtSubmission: answers.filter((a) => a.correctAtSubmission === true).length,
    incorrectAtSubmission: answers.filter((a) => a.correctAtSubmission === false).length,
    unansweredAtSubmission: answers.filter((a) => !a.isAttempted).length,
    scoreAtSubmission: answers.reduce((total, a) => total + a.marksAwardedAtSubmission, 0),
    positiveMarks: Number(attempt.config?.positiveMarks || 0),
    negativeMarks: Number(attempt.config?.negativeMarks || 0),
    finishReason: attempt.finishReason || "manual",
    config: {
      sectionNavigation: attempt.config?.sectionNavigation || "free",
      sectionalTiming: Boolean(attempt.config?.sectionalTiming),
      overallDurationSeconds: attempt.config?.overallDurationSeconds ?? null,
      totalDurationSeconds: attempt.config?.totalDurationSeconds ?? null,
      sections: (attempt.sections || []).map((section) => ({
        name: section.name,
        questionIds: [...(section.questionIds || [])],
        durationSeconds: section.durationSeconds ?? null,
      })),
    },
    savedAt: Date.now(),
  };

  return db.transaction("rw", db.testAttempts, db.testAttemptAnswers, async () => {
    const existing = await db.testAttempts.get(record.id);
    if (existing) return { saved: false, existing: true, attempt: existing };
    await db.testAttempts.add(record);
    await db.testAttemptAnswers.bulkAdd(answers);
    return { saved: true, existing: false, attempt: record };
  });
}

/**
 * Exam history with the current question-bank records attached. Question metadata and answer
 * keys are deliberately live; if a question was deleted its response survives with
 * question: null and the submission-time fallback fields.
 */
export async function getExamAnalyticsData({ paperId } = {}) {
  const attempts = paperId
    ? await db.testAttempts.where("paperId").equals(paperId).toArray()
    : await db.testAttempts.toArray();
  attempts.sort((a, b) => b.submittedAt - a.submittedAt);
  if (!attempts.length) return { attempts: [], responses: [] };

  const responses = await db.testAttemptAnswers
    .where("attemptId")
    .anyOf(attempts.map((attempt) => attempt.id))
    .toArray();
  const questionIds = [...new Set(responses.map((response) => response.questionId))];
  const current = await db.questions.bulkGet(questionIds);
  const byId = new Map(current.filter(Boolean).map((q) => [q.id, q]));
  return {
    attempts,
    responses: responses.map((response) => ({ ...response, question: byId.get(response.questionId) || null })),
  };
}

export async function deleteExamAttempt(attemptId) {
  await db.transaction("rw", db.testAttempts, db.testAttemptAnswers, async () => {
    await db.testAttemptAnswers.where("attemptId").equals(attemptId).delete();
    await db.testAttempts.delete(attemptId);
  });
}

export async function clearExamHistory() {
  await db.transaction("rw", db.testAttempts, db.testAttemptAnswers, async () => {
    await db.testAttemptAnswers.clear();
    await db.testAttempts.clear();
  });
}

/** Per-question and per-paper rollups of submitted exams. */
export async function getAttemptSummaries() {
  const [attempts, answers] = await Promise.all([db.testAttempts.toArray(), db.testAttemptAnswers.toArray()]);
  const submittedAt = new Map(attempts.map((a) => [a.id, a.submittedAt]));

  const questionStats = new Map();
  for (const a of answers) {
    const stat = questionStats.get(a.questionId) || {
      attempts: 0, correct: 0, wrong: 0, skipped: 0, timeMs: 0, last: null, lastAt: 0,
    };
    stat.attempts++;
    stat.timeMs += Number(a.timeSpentMs) || 0;
    const result = !a.isAttempted ? "skipped" : a.correctAtSubmission ? "correct" : "wrong";
    stat[result === "wrong" ? "wrong" : result]++;
    const at = submittedAt.get(a.attemptId) || 0;
    if (at >= stat.lastAt) {
      stat.last = result;
      stat.lastAt = at;
    }
    questionStats.set(a.questionId, stat);
  }

  const paperStats = new Map();
  for (const attempt of attempts) {
    const max = (Number(attempt.totalQuestions) || 0) * (Number(attempt.positiveMarks) || 0);
    const score = Number(attempt.scoreAtSubmission) || 0;
    const stat = paperStats.get(attempt.paperId) || { attempts: 0, best: null, last: null };
    stat.attempts++;
    const entry = { score, max, at: attempt.submittedAt };
    if (!stat.best || (max ? score / max : 0) > (stat.best.max ? stat.best.score / stat.best.max : 0)) stat.best = entry;
    if (!stat.last || entry.at > stat.last.at) stat.last = entry;
    paperStats.set(attempt.paperId, stat);
  }
  return { questionStats, paperStats };
}

/* ------------------------------------------------------------------ */
/* Backup / reset                                                      */
/* ------------------------------------------------------------------ */

export async function readForExport({ paperIds = null, includeHistory = true } = {}) {
  const wanted = paperIds ? new Set(paperIds) : null;
  const [papers, questions, categories] = await Promise.all([
    db.papers.toArray(),
    db.questions.toArray(),
    db.categories.toArray(),
  ]);
  const selectedPapers = wanted ? papers.filter((p) => wanted.has(p.id)) : papers;
  const ids = new Set(selectedPapers.map((p) => p.id));
  const result = {
    papers: selectedPapers,
    questions: questions.filter((q) => ids.has(q.paperId)).sort((a, b) => a.questionNumber - b.questionNumber),
    categories: categories.map(({ type, parentId, name }) => ({ type, parentId, name })),
    attempts: [],
    attemptAnswers: [],
  };
  if (includeHistory) {
    const attempts = (await db.testAttempts.toArray()).filter(
      (a) => ids.has(a.paperId) || (!wanted && a.paperId === "custom"),
    );
    const attemptIds = new Set(attempts.map((a) => a.id));
    result.attempts = attempts;
    result.attemptAnswers = (await db.testAttemptAnswers.toArray()).filter((a) => attemptIds.has(a.attemptId));
  }
  return result;
}

export async function deleteAllData() {
  await db.transaction(
    "rw",
    [db.questions, db.papers, db.images, db.categories, db.testAttempts, db.testAttemptAnswers],
    async () => {
      await Promise.all([
        db.questions.clear(),
        db.papers.clear(),
        db.images.clear(),
        db.categories.clear(),
        db.testAttempts.clear(),
        db.testAttemptAnswers.clear(),
      ]);
    },
  );
}
