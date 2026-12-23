import JSZip from "jszip";
import { getPaperImages } from "../db.js";
import { downloadBlob, safeFileName } from "./format.js";
import { htmlToText } from "./richText.js";
import { isImagePath, normalizeImagePath, questionImageRefs } from "./schema.js";

const LABELS = ["A", "B", "C", "D"];
const isRemote = (ref) => /^(https?:|data:)/i.test(ref);
const clean = (html, text) => (htmlToText(html) || String(text || "")).trim();
const squash = (s) => s.replace(/\s+/g, " ").toLowerCase();

export const topicKey = (q) => JSON.stringify([q.subject || "", q.topic || ""]);

/** Plain, AI-friendly record. `ref` maps a stored image path to its place in the export. */
function toRecord(q, paperTitle, { lang, answers, notes }, ref) {
  const t = (lang === "gu" && q.translations?.gu) || null;
  const v = t ? { ...q, ...t } : q;
  const images = (list) => [...new Set((list || []).filter(Boolean))].map(ref);
  const question = clean(v.questionHtml, v.question);
  const passage = clean(v.comprehensionHtml, v.comprehension);
  const record = {
    paper: paperTitle,
    number: q.questionNumber,
    subject: q.subject || "",
    topic: q.topic || "",
    // Some older imports repeat the passage inside the question text.
    passage: passage && !squash(question).includes(squash(passage).slice(0, 80)) ? passage : "",
    passageImages: images(v.comprehensionImages),
    question,
    images: images([v.questionImage, ...(v.questionImages || [])]),
    options: LABELS.map((label, i) => {
      const raw = v.options?.[i] || "";
      const pictureOnly = !v.optionHtml?.[i] && isImagePath(raw);
      return {
        label,
        text: pictureOnly ? "" : clean(v.optionHtml?.[i], raw),
        images: images([pictureOnly ? raw : null, v.optionImageSources?.[i]]),
      };
    }),
  };
  if (answers) record.answer = LABELS[q.correctAnswerIndex] || "";
  if (notes && q.notes?.trim()) record.notes = q.notes.trim();
  return record;
}

const pics = (list) => list.map((src) => `![image](<${src}>)`).join("\n");

function toMarkdown(records) {
  const blocks = records.map((r) =>
    [
      `## ${r.paper} — Q${r.number}`,
      `Subject: ${r.subject || "Untagged"} | Topic: ${r.topic || "Untagged"}`,
      r.passage && `Passage:\n${r.passage}`,
      pics(r.passageImages),
      r.question,
      pics(r.images),
      r.options.map((o) => [`${o.label}) ${o.text}`.trim(), pics(o.images)].filter(Boolean).join("\n")).join("\n"),
      r.answer !== undefined && `Answer: ${r.answer || "not available"}`,
      r.notes && `Notes:\n${r.notes}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
  return `# PYPA question export (${records.length} questions)\n\n${blocks.join("\n\n---\n\n")}\n`;
}

/**
 * Downloads the given questions as Markdown or JSON. If they use stored images, the file and
 * an images/ folder are zipped together so the references keep working.
 */
export async function downloadQuestions({ questions, papers, format = "md", ...options }) {
  if (!questions.length) throw new Error("No questions match this selection.");
  const zip = new JSZip();
  const records = [];
  let imageCount = 0;
  let missing = 0;

  for (const [index, paper] of papers.entries()) {
    const own = questions.filter((q) => q.paperId === paper.id).sort((a, b) => a.questionNumber - b.questionNumber);
    if (!own.length) continue;
    const stored = own.some((q) => questionImageRefs(q).some((r) => !isRemote(r)))
      ? new Map((await getPaperImages(paper.id)).map((i) => [normalizeImagePath(i.path), i.blob]))
      : new Map();
    const added = new Set();
    const ref = (path) => {
      if (isRemote(path)) return path;
      const key = normalizeImagePath(path);
      const name = `images/p${index + 1}-${safeFileName(paper.id, "paper")}/${key}`;
      if (!added.has(key)) {
        added.add(key);
        if (stored.get(key)) {
          zip.file(name, stored.get(key), { compression: "STORE" });
          imageCount++;
        } else missing++;
      }
      return name;
    };
    for (const q of own) records.push(toRecord(q, paper.displayTitle, options, ref));
  }

  const text = format === "json" ? JSON.stringify(records, null, 2) : toMarkdown(records);
  const base = `pypa-questions-${new Date().toISOString().slice(0, 10)}`;
  if (imageCount) {
    zip.file(`questions.${format}`, text);
    downloadBlob(await zip.generateAsync({ type: "blob", compression: "DEFLATE" }), `${base}.zip`);
  } else {
    const type = format === "json" ? "application/json" : "text/markdown";
    downloadBlob(new Blob([text], { type: `${type};charset=utf-8` }), `${base}.${format}`);
  }
  return { questions: records.length, images: imageCount, missing };
}
