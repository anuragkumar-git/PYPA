import { ACTIVE_EXAM_KEY } from "../../lib/constants.js";

/** The in-progress exam lives in localStorage so a reload or closed tab never loses it. */

export function readActiveExam() {
  try {
    const saved = JSON.parse(localStorage.getItem(ACTIVE_EXAM_KEY) || "null");
    // Sessions saved before strict sectional timing existed (no boolean flag) are discarded.
    if (!saved || !["running", "submitted"].includes(saved.status)) return null;
    if (typeof saved.config?.sectionalTiming !== "boolean") return null;
    return saved;
  } catch {
    return null;
  }
}

export function persistActiveExam(exam) {
  const { questions, ...rest } = exam;
  try {
    localStorage.setItem(ACTIVE_EXAM_KEY, JSON.stringify({ ...rest, questionIds: questions.map((q) => q.id) }));
  } catch {
    /* quota or private mode: the exam keeps running in memory */
  }
}

export function clearActiveExam() {
  try {
    localStorage.removeItem(ACTIVE_EXAM_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** Small summary for the "resume" banner. */
export function describeActiveExam(saved) {
  if (!saved) return null;
  const answers = Object.values(saved.answers || {});
  // Time away does not count, so measure what is left at the moment the exam was paused.
  const now = Math.min(Date.now(), Number(saved.pausedAt) || Number(saved.lastTickAt) || Date.now());
  const section = (saved.sections || []).find((s) => s.deadline && s.deadline > now && !s.locked);
  const deadline = saved.config?.sectionalTiming ? section?.deadline : saved.overallDeadline;
  return {
    paperId: saved.paperId,
    status: saved.status,
    total: saved.questionIds?.length || answers.length,
    answered: answers.filter((a) => Number.isInteger(a.answerIndex)).length,
    remainingSeconds: deadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null,
    expired: Boolean(deadline && deadline <= now),
    startedAt: saved.startedAt,
  };
}
