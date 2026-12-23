import {
  IMAGE_EXTENSIONS,
  MAX_QUESTIONS,
  OPTION_COUNT,
} from "./constants.js";
import { htmlToText, sanitizeQuestionHtml } from "./richText.js";

/* ------------------------------------------------------------------ */
/* Paths and images                                                    */
/* ------------------------------------------------------------------ */

export const isRemoteUrl = (value) => /^https?:\/\//i.test(String(value || "").trim());

export function normalizeImagePath(value) {
  return String(value || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "");
}

export function isImagePath(value) {
  return typeof value === "string" && IMAGE_EXTENSIONS.test(value.trim());
}

const stringList = (value) =>
  (Array.isArray(value) ? value : [])
    .filter((item) => typeof item === "string" && item.trim())
    .map((item) => (isRemoteUrl(item) ? item.trim() : normalizeImagePath(item)));

/** Every image path a question points at (local paths and remote URLs). */
function ownImageRefs(q) {
  return [
    ...stringList([q?.questionImage]),
    ...stringList(q?.questionImages),
    ...stringList(q?.comprehensionImages),
    ...stringList(q?.optionImageSources),
    ...(q?.options || []).filter(isImagePath).map((o) => (isRemoteUrl(o) ? o : normalizeImagePath(o))),
  ];
}

export function questionImageRefs(q) {
  const refs = [...ownImageRefs(q)];
  for (const t of Object.values(q?.translations || {})) refs.push(...ownImageRefs(t));
  return [...new Set(refs)];
}

/** Only the images that must exist in the local image store. */
export function localImageRefs(q) {
  return questionImageRefs(q).filter((path) => !isRemoteUrl(path));
}

/* ------------------------------------------------------------------ */
/* Ids                                                                 */
/* ------------------------------------------------------------------ */

export function makeQuestionId(paperId, questionNumber) {
  return `${paperId}-Q${String(questionNumber).padStart(3, "0")}`;
}

export function nextQuestionNumber(questions, paperId) {
  let max = 0;
  const ids = new Set();
  for (const q of questions) {
    if (q.paperId !== paperId) continue;
    max = Math.max(max, Number(q.questionNumber) || 0);
    ids.add(q.id);
  }
  let next = max + 1;
  while (ids.has(makeQuestionId(paperId, next))) next++;
  return next;
}

export function slugify(value, maxLength = 60) {
  return (
    String(value || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, maxLength)
      .replace(/-+$/g, "") || "paper"
  );
}

export function uniquePaperId(base, existingIds) {
  const taken = new Set([...existingIds].map((id) => String(id).toLowerCase()));
  let candidate = slugify(base);
  if (!/^[A-Za-z0-9]/.test(candidate)) candidate = `p-${candidate}`;
  const root = candidate;
  let n = 2;
  while (taken.has(candidate.toLowerCase())) candidate = `${root}-${n++}`;
  return candidate;
}

export function paperTitle(paper) {
  if (!paper) return "";
  if (paper.id === "custom") return "Custom exam";
  return (
    String(paper.title || "").trim() ||
    [paper.examGroup, paper.date, paper.shift].filter(Boolean).join(" · ") ||
    paper.paperFile ||
    paper.id
  );
}

/* ------------------------------------------------------------------ */
/* Question normalisation                                              */
/* ------------------------------------------------------------------ */

const tagStrip = (html) =>
  String(html || "")
    .replace(/\[\[(?:QUESTION|PASSAGE|OPTION)_IMAGE_\d+\]\]/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .trim();

const cleanHtml = (value) =>
  typeof value === "string" && value.includes("<") ? sanitizeQuestionHtml(value) : typeof value === "string" ? value : "";

/**
 * Canonical question record. Structural problems (identity fields, option count, answer
 * index range) throw. Content problems are kept and flagged so the user can repair them.
 *
 * @param {object} raw
 * @param {number} index  position in the source array, used in error messages
 * @param {{knownImages?: Set<string>|null, keepFlags?: boolean}} options
 *   knownImages: local image paths that exist (null = skip the check)
 *   keepFlags:   keep review flags/reasons that came with the record (imports).
 *                The editor passes false once the user marks a question as reviewed.
 */
export function normalizeQuestion(raw, index = 0, { knownImages = null, keepFlags = true } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Question at array index ${index} must be an object.`);
  }
  const q = { ...raw };
  if (typeof q.id !== "string" || !q.id.trim()) {
    throw new Error(`Question at array index ${index} is missing a non-empty id.`);
  }
  if (typeof q.paperId !== "string" || !q.paperId.trim()) {
    throw new Error(`Question "${q.id}" is missing paperId.`);
  }
  if (!Number.isInteger(q.questionNumber) || q.questionNumber < 1) {
    throw new Error(`Question "${q.id}" must have a positive integer questionNumber.`);
  }

  let options = Array.isArray(q.options) ? [...q.options] : [];
  if (options.length > OPTION_COUNT) {
    throw new Error(`Question "${q.id}" has ${options.length} options; expected at most four.`);
  }
  options = options.map((v) => (typeof v === "string" ? v : ""));
  while (options.length < OPTION_COUNT) options.push("");

  const padList = (list, fill) => {
    const out = Array.isArray(list) ? list.slice(0, OPTION_COUNT) : [];
    while (out.length < OPTION_COUNT) out.push(fill);
    return out;
  };
  const optionHtml = padList(q.optionHtml, "").map((v) => cleanHtml(v));
  const optionImageSources = padList(q.optionImageSources, null).map((v) =>
    typeof v === "string" && v.trim() ? (isRemoteUrl(v) ? v.trim() : normalizeImagePath(v)) : null,
  );

  const suppliedAnswerText = typeof q.correctAnswer === "string" ? q.correctAnswer.trim() : "";
  let answerIndex = q.correctAnswerIndex;
  if (answerIndex === undefined || answerIndex === null || answerIndex === "") {
    const match = suppliedAnswerText ? options.findIndex((o) => o.trim() === suppliedAnswerText) : -1;
    answerIndex = match >= 0 ? match : null;
  } else if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= OPTION_COUNT) {
    throw new Error(
      `Question "${q.id}" has an invalid correctAnswerIndex; expected an integer from 0 to 3.`,
    );
  }

  const questionImages = [
    ...new Set([...stringList([q.questionImage]), ...stringList(q.questionImages)]),
  ];
  const comprehensionImages = stringList(q.comprehensionImages);

  q.options = options;
  q.optionHtml = optionHtml;
  q.optionImageSources = optionImageSources;
  q.questionImages = questionImages;
  q.questionImage = questionImages[0] || null;
  q.comprehensionImages = comprehensionImages;
  q.question = typeof q.question === "string" ? q.question : "";
  q.questionHtml = cleanHtml(q.questionHtml);
  q.comprehension = typeof q.comprehension === "string" ? q.comprehension : "";
  q.comprehensionHtml = cleanHtml(q.comprehensionHtml);
  q.subject = typeof q.subject === "string" ? q.subject.trim() : "";
  q.topic = typeof q.topic === "string" ? q.topic.trim() : "";
  q.notes = typeof q.notes === "string" ? q.notes : "";
  q.starred = Boolean(q.starred);
  q.correctAnswerIndex = answerIndex;
  q.correctAnswer = Number.isInteger(answerIndex)
    ? options[answerIndex] || ""
    : typeof q.correctAnswer === "string"
      ? q.correctAnswer
      : "";

  q.lang = (raw.lang ?? raw.questionLang) === "gu" ? "gu" : "en";
  q.translations = normalizeTranslations(raw);

  const referenced = localImageRefs(q);
  const missingImages = knownImages === null ? [] : referenced.filter((p) => !knownImages.has(p));

  const hasStemText = Boolean(q.question.trim() || tagStrip(q.questionHtml));
  const hasStemImage = questionImages.length > 0 || comprehensionImages.length > 0;
  const stemMissing = !hasStemText && !hasStemImage;
  const optionMissing = options.some(
    (o, i) => !o.trim() && !tagStrip(optionHtml[i]) && !optionImageSources[i],
  );
  const answerMissing = answerIndex === null;
  const answerMismatch =
    Number.isInteger(answerIndex) &&
    suppliedAnswerText.length > 0 &&
    options[answerIndex].trim().length > 0 &&
    !isImagePath(options[answerIndex]) &&
    suppliedAnswerText !== options[answerIndex].trim();

  const contentReasons = [
    ...(stemMissing ? ["Question text is missing"] : []),
    ...(optionMissing ? ["One or more options are missing"] : []),
    ...(answerMissing ? ["Correct answer is missing or cannot be resolved"] : []),
    ...(answerMismatch ? ["correctAnswer does not match the selected option"] : []),
    ...missingImages.map((p) => `Missing image: ${p}`),
  ];
  const priorReasons = keepFlags && Array.isArray(raw.reviewReasons) ? raw.reviewReasons : [];
  const priorFlag = keepFlags && (raw.visualReviewNeeded === true || raw.practiceReady === false);

  const needsReview = priorFlag || contentReasons.length > 0;
  // Field names are kept from the original schema so existing databases and backups stay valid.
  q.visualReviewNeeded = needsReview;
  q.practiceReady = !needsReview && Number.isInteger(answerIndex);
  q.reviewReasons = [...new Set([...priorReasons, ...contentReasons])];
  return q;
}

const optionList = (value, fill) => {
  const out = Array.isArray(value) ? value.slice(0, OPTION_COUNT) : [];
  while (out.length < OPTION_COUNT) out.push(fill);
  return out;
};

/**
 * `translations.gu` in canonical form. Also upgrades the flat `*_guj_*` fields written by the earlier answer-key
 * prototype (question_guj_text, options_guj_text, …) so those backups import cleanly.
 */
function normalizeTranslations(raw) {
  const out = {};
  const given = raw.translations && typeof raw.translations === "object" ? raw.translations : {};
  const legacy =
    !given.gu && (raw.hasGujarati || raw.question_guj_text || raw.options_guj_text)
      ? {
          question: raw.question_guj_text,
          questionImages: raw.question_guj_images?.length ? raw.question_guj_images : raw.question_guj_image ? [raw.question_guj_image] : [],
          options: raw.options_guj_text,
          optionImageSources: raw.option_guj_image_sources,
        }
      : null;
  const t = given.gu || legacy;
  if (t && typeof t === "object") {
    const images = [...new Set([...stringList([t.questionImage]), ...stringList(t.questionImages)])];
    out.gu = {
      question: typeof t.question === "string" ? t.question : "",
      questionHtml: cleanHtml(t.questionHtml),
      questionImages: images,
      questionImage: images[0] || null,
      options: optionList(t.options, "").map((v) => (typeof v === "string" ? v : "")),
      optionHtml: optionList(t.optionHtml, "").map((v) => cleanHtml(v)),
      optionImageSources: optionList(t.optionImageSources, null).map((v) =>
        typeof v === "string" && v.trim() ? (isRemoteUrl(v) ? v.trim() : normalizeImagePath(v)) : null,
      ),
      hasQuestionSnapshot: Boolean(t.hasQuestionSnapshot),
    };
  }
  return out;
}

/** Same checks as normalizeQuestion, used to filter what is exam-eligible. */
export function isQuestionReady(q) {
  if (!q || q.practiceReady === false || q.visualReviewNeeded) return false;
  const hasStem =
    Boolean((q.question || "").trim()) ||
    Boolean(tagStrip(q.questionHtml)) ||
    (q.questionImages || []).length > 0 ||
    Boolean(q.questionImage) ||
    (q.comprehensionImages || []).length > 0;
  return (
    hasStem &&
    Array.isArray(q.options) &&
    q.options.length === OPTION_COUNT &&
    q.options.every((o, i) => (typeof o === "string" && o.trim()) || q.optionImageSources?.[i] || tagStrip(q.optionHtml?.[i])) &&
    Number.isInteger(q.correctAnswerIndex) &&
    q.correctAnswerIndex >= 0 &&
    q.correctAnswerIndex < OPTION_COUNT
  );
}

export function validateQuestionBank(rawQuestions, { existingIds = new Set(), knownImages = null } = {}) {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw new Error("The file must contain a non-empty list of questions.");
  }
  if (rawQuestions.length > MAX_QUESTIONS) {
    throw new Error(`This import exceeds the ${MAX_QUESTIONS.toLocaleString()} question limit.`);
  }
  const ids = new Set();
  const numbers = new Set();
  const normalized = rawQuestions.map((raw, i) => normalizeQuestion(raw, i, { knownImages }));
  for (const q of normalized) {
    if (existingIds.has(q.id) || ids.has(q.id)) {
      throw new Error(`Duplicate question id "${q.id}". IDs must be globally unique.`);
    }
    ids.add(q.id);
    const key = `${q.paperId}\u0000${q.questionNumber}`;
    if (numbers.has(key)) {
      throw new Error(`Duplicate questionNumber ${q.questionNumber} in paper "${q.paperId}".`);
    }
    numbers.add(key);
  }
  return normalized;
}

/* ------------------------------------------------------------------ */
/* Display helpers                                                     */
/* ------------------------------------------------------------------ */

export function questionStemText(q) {
  return (q?.question || "").trim() || htmlToText(q?.questionHtml || "");
}

export function questionPreview(q, max = 240) {
  const text = questionStemText(q).replace(/\s+/g, " ");
  if (!text) return q?.questionImages?.length || q?.questionImage ? "Image-based question" : "Question text missing";
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

export function sortByNumber(questions) {
  return [...questions].sort((a, b) => a.questionNumber - b.questionNumber);
}

/** Paper summary derived from its questions. */
export function summariseQuestions(questions) {
  let ready = 0;
  const sections = new Map();
  for (const q of questions) {
    if (isQuestionReady(q)) ready++;
    const name = q.subject || "General";
    sections.set(name, (sections.get(name) || 0) + 1);
  }
  return {
    total: questions.length,
    ready,
    needsReview: questions.length - ready,
    sections: [...sections.entries()].map(([name, count]) => ({ name, count })),
  };
}
