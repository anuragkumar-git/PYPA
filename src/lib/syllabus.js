import { IMAGE_EXTENSIONS } from "./constants.js";

/**
 * Topic tagging helpers. Everything here is plain data in / plain data out so it can be tested without React.
 *
 * Saved syllabi live in localStorage (small text, per browser). A syllabus is
 *   { id, name, text }   where `text` is the editable source:
 *
 *     Mathematics
 *     - Number System
 *     - Percentage
 *     General Awareness: History, Polity, Geography
 */

const STORE_KEY = "pypa-syllabi-v1";
const LAST_KEY = "pypa-syllabus-last-v1";

export function loadSyllabi() {
  try {
    const list = JSON.parse(localStorage.getItem(STORE_KEY) || "[]");
    return Array.isArray(list)
      ? list.filter((s) => s && typeof s.id === "string" && typeof s.name === "string" && typeof s.text === "string")
      : [];
  } catch {
    return [];
  }
}

export function saveSyllabi(list) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export function loadLastSyllabusId() {
  try {
    return localStorage.getItem(LAST_KEY) || "";
  } catch {
    return "";
  }
}

export function rememberSyllabusId(id) {
  try {
    localStorage.setItem(LAST_KEY, id || "");
  } catch {
    /* optional */
  }
}

export const newSyllabusId = () => `syl-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/* ------------------------------------------------------------------ */
/* Matching                                                            */
/* ------------------------------------------------------------------ */

/** Case-, punctuation- and spacing-insensitive key ("Ratio & Proportion" == "ratio and proportion"; "and" is ignored). */
export function norm(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/&/g, " ")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .replace(/(^| )and(?= |$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Topics that mean "nobody has tagged this yet". */
export function isUntaggedTopic(topic) {
  return ["", "mixed topics", "mixed topic", "mixed", "uncategorised", "uncategorized", "unknown"].includes(norm(topic));
}

/* ------------------------------------------------------------------ */
/* Parsing the syllabus text                                           */
/* ------------------------------------------------------------------ */

const BULLET_AT_START = /^\s*[-*•–—·▪●]\s+/;
const cleanName = (value) =>
  String(value)
    .replace(/\*\*|__|`/g, "")
    .replace(/^#+\s*/, "")
    .replace(/^\s*\d+[.)]\s+/, "")
    .replace(/[:：]\s*$/, "")
    .replace(/[.;]\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Text -> { subjects: [{ name, topics: [] }], warnings: [] }.
 * A line is a topic when it starts with a bullet or is indented under a subject; anything else starts a subject.
 * "Subject: topic, topic" on one line is also understood.
 */
export function parseSyllabus(text) {
  const subjects = [];
  const warnings = [];
  const byKey = new Map();
  let current = null;

  const subject = (name) => {
    const key = norm(name);
    if (!byKey.has(key)) {
      const entry = { name, topics: [] };
      byKey.set(key, entry);
      subjects.push(entry);
    }
    return byKey.get(key);
  };
  const addTopic = (target, name) => {
    const clean = cleanName(name);
    if (!clean) return;
    if (!target.topics.some((t) => norm(t) === norm(clean))) target.topics.push(clean);
  };

  String(text ?? "")
    .split(/\r?\n/)
    .forEach((raw) => {
      const line = raw.replace(/\t/g, "    ");
      if (!line.trim()) return;
      const indented = /^\s{2,}\S/.test(line);
      const bulleted = BULLET_AT_START.test(line);
      if (bulleted || (indented && current)) {
        if (!current) {
          warnings.push(`Topic "${cleanName(line.replace(BULLET_AT_START, ""))}" has no subject above it and was ignored.`);
          return;
        }
        addTopic(current, line.replace(BULLET_AT_START, ""));
        return;
      }
      const colon = line.search(/[:：]/);
      if (colon > 0 && line.slice(colon + 1).trim()) {
        current = subject(cleanName(line.slice(0, colon)));
        const rest = line.slice(colon + 1);
        (rest.includes(";") ? rest.split(";") : rest.split(",")).forEach((t) => addTopic(current, t));
        return;
      }
      const name = cleanName(line);
      if (name) current = subject(name);
    });

  subjects.forEach((s) => {
    if (!s.topics.length) warnings.push(`"${s.name}" has no topics, so its questions can only be tagged with the subject.`);
  });
  return { subjects, warnings };
}

export const syllabusStats = (subjects) => ({
  subjects: subjects.length,
  topics: subjects.reduce((n, s) => n + s.topics.length, 0),
});

/* ------------------------------------------------------------------ */
/* Prompts                                                             */
/* ------------------------------------------------------------------ */

const FORMAT_EXAMPLE = `Mathematics
- Number System
- Percentage
General Awareness: History, Polity, Geography`;

/** A prompt that asks any AI to write a syllabus in the format parseSyllabus() reads. */
export function buildSyllabusRequestPrompt(examName) {
  return `Write the syllabus for this exam: "${examName || "<exam name>"}".

Use the official subject names of the exam (the same names its question paper sections use).
Under each subject list 8 to 25 specific topics, at the level you'd use to label a single question.
Reply with plain text only (no tables, no commentary), exactly in this format:

${FORMAT_EXAMPLE}`;
}

/** Placeholders the importer leaves where an image sits, e.g. [[QUESTION_IMAGE_0]]. */
const IMAGE_TOKEN = /\[\[[A-Z]+_IMAGE_\d+\]\]/g;
const HAS_IMAGE_TOKEN = /\[\[[A-Z]+_IMAGE_\d+\]\]/;
const squash = (value) => String(value ?? "").replace(IMAGE_TOKEN, " ").replace(/\s+/g, " ").trim();
const stripHtml = (value) => squash(String(value ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " "));

/** One-line text of a question for lists: image placeholders never leak through. */
export function questionSnippet(q, max = 80) {
  const text = squash(q.question) || stripHtml(q.questionHtml) || squash(q.translations?.gu?.question);
  if (!text) return "(image question)";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
const clip = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

function optionText(q, index, translated) {
  const sources = translated || q;
  const raw = String(sources.options?.[index] ?? "");
  const text = squash(raw);
  const hasImage = Boolean(q.optionImageSources?.[index]) || IMAGE_EXTENSIONS.test(raw) || HAS_IMAGE_TOKEN.test(raw);
  if (!text || IMAGE_EXTENSIONS.test(text)) return hasImage ? "[image]" : "";
  return clip(text, 70) + (hasImage ? " [image]" : "");
}

/** Plain-text summary of one question for a prompt. */
export function describeQuestion(q, seenPassages, label = q.questionNumber) {
  const gu = q.translations?.gu;
  const english = squash(q.question) || stripHtml(q.questionHtml);
  const stem = english || squash(gu?.question);
  const useGujarati = !english && Boolean(stem);
  const parts = [];
  const section = q.subject ? ` [paper section: ${clip(q.subject, 40)}]` : "";

  const passage = squash(q.comprehension) || stripHtml(q.comprehensionHtml);
  if (passage) {
    const key = norm(passage).slice(0, 80);
    if (seenPassages.has(key)) parts.push(`(uses the passage shown with #${seenPassages.get(key)})`);
    else {
      seenPassages.set(key, label);
      parts.push(`Passage: ${clip(passage, 280)}`);
    }
  }
  const images =
    (q.questionImages?.length || 0) + (q.questionImage ? 1 : 0) + (q.comprehensionImages?.length || 0) +
    (HAS_IMAGE_TOKEN.test(String(q.question ?? "")) ? 1 : 0);
  if (stem) parts.push(`Q: ${clip(stem, 420)}`);
  else parts.push("Q: [question is only an image]");
  if (stem && images) parts.push("[also has an image]");

  const opts = [0, 1, 2, 3]
    .map((i) => {
      const text = optionText(q, i, useGujarati ? gu : null);
      return text ? `${"ABCD"[i]}) ${text}` : "";
    })
    .filter(Boolean);
  if (opts.length) parts.push(opts.join("  "));

  return `#${label}${section} ${parts.join(" ")}`;
}

export function syllabusAsPromptText(syllabusName, subjects) {
  return [
    `SYLLABUS "${syllabusName}"`,
    ...subjects.flatMap((s) => [s.name, ...(s.topics.length ? s.topics.map((t) => `  - ${t}`) : ["  (no topics listed)"])]),
  ].join("\n");
}

/** Split sorted questions into prompt-sized groups. */
export function chunkQuestions(questions, size) {
  const chunks = [];
  for (let i = 0; i < questions.length; i += size) chunks.push(questions.slice(i, i + size));
  return chunks;
}

/** How a question is numbered in prompts and replies: its own number, or list position when numbers repeat. */
export function makeKeyOf(questions) {
  const numbers = questions.map((q) => q.questionNumber);
  const repeated = new Set(numbers).size !== numbers.length;
  if (!repeated) return { keyOf: (q) => q.questionNumber, repeated };
  const position = new Map(questions.map((q, i) => [q.id, i + 1]));
  return { keyOf: (q) => position.get(q.id), repeated };
}

export function buildTagPrompt({ syllabusName, subjects, questions, part = 1, parts = 1, keyOf = (q) => q.questionNumber }) {
  const seen = new Map();
  const numbers = questions.map(keyOf);
  const range = numbers.length ? `#${numbers[0]} to #${numbers[numbers.length - 1]}` : "";
  return `You are tagging exam questions with a subject and a topic from a fixed syllabus${parts > 1 ? ` (part ${part} of ${parts})` : ""}.

${syllabusAsPromptText(syllabusName, subjects)}

RULES
- "subject" and "topic" must be copied exactly from the syllabus above. Never invent or rename them.
- The topic must belong to the chosen subject.
- Decide by what the question actually tests, not by stray words in it.
- "[paper section: …]" is only the heading the paper printed. It can be coarse or wrong, so treat it as a hint.
- Questions may be in English or Gujarati. Images are not shown to you.
- If you can't decide the topic, use null for "topic". If you can't even decide the subject, use null for both.
- Tag every question listed below (${questions.length} questions, ${range}). Do not skip any.

REPLY FORMAT
Reply with ONLY a JSON array and nothing else, one object per question, like:
[{"n": 1, "subject": "Mathematics", "topic": "Percentage"}, {"n": 2, "subject": "General Awareness", "topic": null}]
"n" is the question number after the #.

QUESTIONS
${questions.map((q) => describeQuestion(q, seen, keyOf(q))).join("\n")}`;
}

/* ------------------------------------------------------------------ */
/* Reading the AI's reply                                              */
/* ------------------------------------------------------------------ */

/** Every balanced [...] or {...} block in `text` (string-aware), outermost first. */
function balancedBlocks(text, open, close) {
  const blocks = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = depth > 0;
    else if (c === open) {
      if (depth === 0) start = i;
      depth++;
    } else if (c === close && depth > 0) {
      depth--;
      if (depth === 0) blocks.push(text.slice(start, i + 1));
    }
  }
  return blocks;
}

function tryParse(chunk) {
  for (const candidate of [chunk, chunk.replace(/,\s*([\]}])/g, "$1")]) {
    try {
      return JSON.parse(candidate);
    } catch {
      /* try the next repair */
    }
  }
  return null;
}

/** Pull [{n, subject, topic}] out of whatever the AI pasted: fenced, chatty, or several arrays back to back. */
export function parseTagReply(text) {
  const cleaned = String(text ?? "").replace(/```[a-zA-Z]*/g, "\n").replace(/[“”]/g, '"');
  const rawItems = [];
  const arrays = balancedBlocks(cleaned, "[", "]");
  for (const block of arrays) {
    const value = tryParse(block);
    if (Array.isArray(value)) rawItems.push(...value);
  }
  if (!rawItems.length) {
    for (const block of balancedBlocks(cleaned, "{", "}")) {
      const value = tryParse(block);
      if (value && typeof value === "object") rawItems.push(value);
    }
  }
  const byNumber = new Map();
  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const n = Number.parseInt(String(item.n ?? item.number ?? item.q ?? item.id ?? "").match(/\d+/)?.[0], 10);
    if (!Number.isInteger(n)) continue;
    const field = (v) => (typeof v === "string" && v.trim() && norm(v) !== "null" ? v.trim() : null);
    byNumber.set(n, { n, subject: field(item.subject), topic: field(item.topic) });
  }
  return byNumber;
}

function findUnique(candidates, wanted, nameOf = (x) => x) {
  const key = norm(wanted);
  if (!key) return null;
  const exact = candidates.filter((c) => norm(nameOf(c)) === key);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const loose = candidates.filter((c) => {
    const name = norm(nameOf(c));
    return name && (name.includes(key) || key.includes(name));
  });
  return loose.length === 1 ? loose[0] : null;
}

/**
 * Check the AI's answers against the syllabus. One row per question, in paper order.
 * status: ok | subject-only | unknown-topic | unknown | missing
 */
export function matchTags(byNumber, subjects, questions, keyOf = (q) => q.questionNumber) {
  return questions.map((question) => {
    const item = byNumber.get(keyOf(question));
    const row = {
      question,
      aiSubject: item?.subject || "",
      aiTopic: item?.topic || "",
      subject: "",
      topic: "",
      status: "missing",
      edited: false,
    };
    if (!item) return row;

    let subject = item.subject ? findUnique(subjects, item.subject, (s) => s.name) : null;
    let topic = null;
    if (item.topic) {
      if (subject) topic = findUnique(subject.topics, item.topic);
      if (!subject || !topic) {
        // The subject was wrong/missing but the topic names exactly one place in the syllabus: trust the topic.
        const owners = subjects.filter((s) => s.topics.some((t) => norm(t) === norm(item.topic)));
        if (owners.length === 1 && (!topic || !subject)) {
          subject = owners[0];
          topic = owners[0].topics.find((t) => norm(t) === norm(item.topic));
        }
      }
    }
    row.subject = subject?.name || "";
    row.topic = typeof topic === "string" ? topic : "";
    if (subject && row.topic) row.status = "ok";
    else if (subject && !item.topic) row.status = "subject-only";
    else if (subject) row.status = "unknown-topic";
    else row.status = "unknown";
    return row;
  });
}

/**
 * What would be saved for one row. Returns null when nothing should change.
 * `updateSubject` false keeps each question's own subject, so only rows whose subject already agrees are applied.
 */
export function updateForRow(row, { updateSubject }) {
  const q = row.question;
  if (!row.subject) return null;
  const sameSubject = norm(row.subject) === norm(q.subject);
  if (!updateSubject && !sameSubject) return null;
  if (!row.topic && sameSubject) return null; // nothing new to say about this question
  const subject = updateSubject ? row.subject : q.subject;
  const topic = row.topic;
  if (subject === q.subject && topic === q.topic) return null;
  return { id: q.id, subject, topic };
}
