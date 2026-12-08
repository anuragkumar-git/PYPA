import { MAX_IMPORT_BYTES } from "./constants.js";
import { uniquePaperId, validateQuestionBank } from "./schema.js";
import { parseTcsIonResponseSheet, peekResponseSheetMetadata } from "../responseSheetParser.js";
import { toPypaQuestionBank } from "../pdfImport/toPypa.js";

/**
 * Every importer (response-sheet HTML, response-sheet URL, PDF, backup file) produces the
 * same "draft": papers + questions + image blobs that have already been normalised. The
 * add-paper dialog previews a draft and commits it with db.importPapers().
 */

export function summariseDraft(draft) {
  return {
    papers: draft.papers.length,
    questions: draft.questions.length,
    images: draft.imageEntries.length,
    needsReview: draft.questions.filter((q) => !q.practiceReady).length,
    attempts: draft.attempts?.length || 0,
  };
}

/* ----------------------------- response sheet ----------------------------- */

const DIGIALM_PATH = "/touchstone/AssessmentQPHTMLMode1/";

export function validateResponseSheetUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Enter a valid HTTPS response-sheet URL.");
  }
  if (url.protocol !== "https:" || !url.pathname.includes(DIGIALM_PATH)) {
    throw new Error("Only Digialm (TCS iON) response-sheet links are supported.");
  }
  return url;
}

/** Digialm blocks browser CORS, so the page is fetched through the /api/fetch-response function. */
export async function fetchResponseSheet(rawUrl) {
  const url = validateResponseSheetUrl(rawUrl);
  let response;
  try {
    response = await fetch("/api/fetch-response", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: url.href }),
    });
  } catch {
    throw new Error("Could not reach the import service. Check your connection, or upload the saved HTML file instead.");
  }
  const payload = await response.json().catch(() => null);
  if (!payload) {
    throw new Error(
      "The import service is not available here (it runs on the deployed app). Save the page as HTML and upload that file instead.",
    );
  }
  if (!response.ok) throw new Error(payload.error || `The import service returned HTTP ${response.status}.`);
  if (typeof payload.html !== "string" || !payload.html.trim()) {
    throw new Error("The link did not return a readable response sheet.");
  }
  return { html: payload.html, finalUrl: payload.finalUrl || url.href };
}

export async function draftFromResponseSheet(html, { existingPaperIds, sourceLabel = "", imageOrigin } = {}) {
  if (new Blob([html]).size > MAX_IMPORT_BYTES) throw new Error("The response sheet exceeds the 100 MB limit.");
  const meta = peekResponseSheetMetadata(html);
  if (!meta) throw new Error("This HTML does not look like a supported TCS iON / Digialm response sheet.");

  const title =
    [meta.examGroup, meta.dateText, meta.shift].filter(Boolean).join(" · ") || "Imported response sheet";
  const paperId = uniquePaperId(title, existingPaperIds);
  const parsed = await parseTcsIonResponseSheet(html, paperId, imageOrigin);

  const knownImages = new Set(parsed.imageEntries.map((item) => item.path));
  const questions = validateQuestionBank(parsed.questions, { knownImages });
  const m = parsed.metadata;
  const imageEntries = parsed.imageEntries.map((item) => ({ ...item, paperId }));

  return {
    kind: "tcs",
    papers: [
      {
        id: paperId,
        title,
        date: m.date || "",
        shift: m.shift || "",
        paperFile: "",
        examGroup: m.examGroup || "",
        positiveMarks: m.positiveMarks,
        negativeMarks: m.negativeMarks,
        responseAnalytics: m.responseAnalytics,
        source: "TCS iON / Digialm response sheet",
        importType: "tcs-response-sheet",
        sourceLabel,
      },
    ],
    questions,
    imageEntries,
    categories: [],
    attempts: [],
    attemptAnswers: [],
    warnings: parsed.questionIssues.length
      ? [`${parsed.questionIssues.length} question(s) have structural issues and will be flagged for review.`]
      : [],
  };
}

/* ---------------------------------- PDF ---------------------------------- */

export function draftFromPdf(extracted, { existingPaperIds }) {
  const title = String(extracted.title || "").trim() || extracted.source?.fileName || "Imported PDF paper";
  const paperId = uniquePaperId(title, existingPaperIds);
  const converted = toPypaQuestionBank(extracted, paperId);
  const knownImages = new Set(converted.imageEntries.map((item) => item.path));
  const questions = validateQuestionBank(converted.questions, { knownImages });
  const marking = extracted.meta?.marking || {};
  const record = converted.paperRecord;

  return {
    kind: "pdf",
    papers: [
      {
        ...record,
        title,
        positiveMarks: Number.isFinite(marking.correct) ? marking.correct : null,
        negativeMarks: Number.isFinite(marking.negative) ? marking.negative : null,
        source: "PDF response sheet",
        importType: record.importType || "pdf-response-sheet",
      },
    ],
    questions,
    imageEntries: converted.imageEntries.map((item) => ({ ...item, paperId })),
    categories: [],
    attempts: [],
    attemptAnswers: [],
    warnings: extracted.warnings || [],
  };
}
