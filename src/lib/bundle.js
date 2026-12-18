import JSZip from "jszip";
import { readForExport, getPaperImages } from "../db.js";
import {
  BUNDLE_FORMAT,
  BUNDLE_VERSION,
  DB_VERSION,
  IMAGE_EXTENSIONS,
  IMAGE_MIME,
  MAX_IMPORT_BYTES,
} from "./constants.js";
import { downloadBlob, safeFileName } from "./format.js";
import { localImageRefs, normalizeImagePath, validateQuestionBank } from "./schema.js";

/**
 * PYPA backup bundle (format "pypa-bundle", version 5 = database version 5):
 *   manifest.json
 *   data/papers.json  data/questions.json  data/categories.json
 *   data/attempts.json  data/attempt-answers.json         (exam history, optional)
 *   blobs/<paper-folder>/<image path as stored in the database>
 * Image paths are stored verbatim, so a bundle restores byte-for-byte.
 * Legacy files (a bare questions array, or a ZIP with questions.json at the root) are still
 * accepted by readBackupFile().
 */

export async function exportBundle({ paperIds = null, includeHistory = true } = {}) {
  const data = await readForExport({ paperIds, includeHistory });
  if (!data.papers.length) throw new Error("There is nothing to export yet.");

  const zip = new JSZip();
  const folders = {};
  let imageCount = 0;
  for (const [index, paper] of data.papers.entries()) {
    const folder = `p${index + 1}-${safeFileName(paper.id, "paper")}`;
    folders[folder] = paper.id;
    for (const image of await getPaperImages(paper.id)) {
      if (!image.blob) continue;
      zip.file(`blobs/${folder}/${image.path}`, image.blob, { compression: "STORE" });
      imageCount++;
    }
  }

  const manifest = {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    dbVersion: DB_VERSION,
    app: "PYPA",
    exportedAt: new Date().toISOString(),
    includesHistory: includeHistory,
    paperFolders: folders,
    counts: {
      papers: data.papers.length,
      questions: data.questions.length,
      images: imageCount,
      attempts: data.attempts.length,
    },
  };
  zip.file("manifest.json", JSON.stringify(manifest, null, 2));
  zip.file("data/papers.json", JSON.stringify(data.papers));
  zip.file("data/questions.json", JSON.stringify(data.questions));
  zip.file("data/categories.json", JSON.stringify(data.categories));
  if (includeHistory) {
    zip.file("data/attempts.json", JSON.stringify(data.attempts));
    zip.file("data/attempt-answers.json", JSON.stringify(data.attemptAnswers));
  }

  const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
  const date = new Date().toISOString().slice(0, 10);
  const name =
    data.papers.length === 1 ? `pypa-${safeFileName(data.papers[0].id)}-${date}.zip` : `pypa-backup-${date}.zip`;
  return { blob, filename: name, counts: manifest.counts };
}

export async function downloadBundle(options) {
  const { blob, filename, counts } = await exportBundle(options);
  downloadBlob(blob, filename);
  return counts;
}

/* -------------------------------- import --------------------------------- */

const mimeFor = (path) => IMAGE_MIME[path.split(".").pop().toLowerCase().split(/[?#]/)[0]] || "application/octet-stream";

async function readJsonEntry(zip, path, fallback) {
  const entry = zip.file(path);
  if (!entry) return fallback;
  try {
    return JSON.parse(await entry.async("text"));
  } catch {
    throw new Error(`"${path}" in this backup is not valid JSON.`);
  }
}

function assertSafeZip(zip) {
  let total = 0;
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    total += entry._data?.uncompressedSize || 0;
    if (total > MAX_IMPORT_BYTES) throw new Error("This archive expands beyond the 100 MB limit.");
    if (normalizeImagePath(entry.name).split("/").includes("..")) throw new Error(`Unsafe path in archive: ${entry.name}`);
  }
}

function validatePerPaper(rawQuestions, papers, imagesByPaper) {
  const knownPaperIds = new Set(papers.map((p) => p.id));
  const byPaper = new Map();
  for (const q of rawQuestions) {
    if (!knownPaperIds.has(q?.paperId)) {
      throw new Error(`Question "${q?.id}" belongs to paper "${q?.paperId}", which is not in this file.`);
    }
    if (!byPaper.has(q.paperId)) byPaper.set(q.paperId, []);
    byPaper.get(q.paperId).push(q);
  }
  const all = [];
  const seen = new Set();
  for (const [paperId, group] of byPaper) {
    for (const q of validateQuestionBank(group, { knownImages: imagesByPaper.get(paperId) || new Set() })) {
      if (seen.has(q.id)) throw new Error(`Duplicate question id "${q.id}".`);
      seen.add(q.id);
      all.push(q);
    }
  }
  return all;
}

function derivePapersFromQuestions(rawQuestions) {
  const papers = new Map();
  for (const q of rawQuestions) {
    if (!q?.paperId || papers.has(q.paperId)) continue;
    papers.set(q.paperId, {
      id: q.paperId,
      title: q.paperId,
      date: q.date || "",
      shift: q.shift || "",
      paperFile: q.paperFile || "",
      source: "Imported question file",
      importType: "legacy-json",
    });
  }
  return [...papers.values()];
}

const emptyDraft = (kind) => ({
  kind,
  papers: [],
  questions: [],
  imageEntries: [],
  categories: [],
  attempts: [],
  attemptAnswers: [],
  warnings: [],
});

function finishBundleDraft(draft, rawQuestions, imagesByPaper) {
  draft.questions = validatePerPaper(rawQuestions, draft.papers, imagesByPaper);
  const flagged = draft.questions.filter((q) => !q.practiceReady).length;
  if (flagged) draft.warnings.push(`${flagged} question(s) are flagged for review.`);
  return draft;
}

export async function readBackupFile(file) {
  if (file.size > MAX_IMPORT_BYTES) throw new Error("This file exceeds the 100 MB limit.");
  const isZip = /\.zip$/i.test(file.name) || /zip/.test(file.type);

  /* ------------------------------ ZIP ------------------------------ */
  if (isZip) {
    let zip;
    try {
      zip = await JSZip.loadAsync(file, { checkCRC32: true });
    } catch {
      throw new Error("This is not a readable ZIP archive.");
    }
    assertSafeZip(zip);

    // Unzipping and compressing again usually wraps everything in one extra folder.
    const manifestName = Object.keys(zip.files).find((n) => /^([^/]+\/)?manifest\.json$/.test(n) && !n.startsWith("__MACOSX/"));
    const root = manifestName ? manifestName.slice(0, -"manifest.json".length) : "";
    const manifest = await readJsonEntry(zip, `${root}manifest.json`, null);
    if (manifest?.format === BUNDLE_FORMAT) {
      if (Number(manifest.version) > BUNDLE_VERSION) {
        throw new Error("This backup was made by a newer version of PYPA. Update the app, then try again.");
      }
      const draft = emptyDraft("bundle");
      draft.papers = await readJsonEntry(zip, `${root}data/papers.json`, []);
      draft.categories = await readJsonEntry(zip, `${root}data/categories.json`, []);
      draft.attempts = await readJsonEntry(zip, `${root}data/attempts.json`, []);
      draft.attemptAnswers = await readJsonEntry(zip, `${root}data/attempt-answers.json`, []);
      const rawQuestions = await readJsonEntry(zip, `${root}data/questions.json`, []);
      if (!draft.papers.length) throw new Error("This backup contains no papers.");

      const folderToPaper = manifest.paperFolders || {};
      const imagesByPaper = new Map();
      const onlyPaperId = draft.papers.length === 1 ? draft.papers[0].id : null;
      let unmatched = 0;
      for (const entry of Object.values(zip.files)) {
        if (entry.dir || !entry.name.startsWith(`${root}blobs/`)) continue;
        const [, folder, ...rest] = entry.name.slice(root.length).split("/");
        const paperId = folderToPaper[folder] || onlyPaperId;
        const path = normalizeImagePath(rest.join("/"));
        if (!path || !IMAGE_EXTENSIONS.test(path)) continue;
        if (!paperId) {
          unmatched++;
          continue;
        }
        const raw = await entry.async("blob");
        const blob = raw.type ? raw : new Blob([raw], { type: mimeFor(path) });
        draft.imageEntries.push({ paperId, path, blob });
        if (!imagesByPaper.has(paperId)) imagesByPaper.set(paperId, new Set());
        imagesByPaper.get(paperId).add(path);
      }
      if (unmatched) draft.warnings.push(`${unmatched} image(s) could not be matched to a paper and were left out.`);
      return finishBundleDraft(draft, rawQuestions, imagesByPaper);
    }

    /* Legacy export: questions.json at the root, images under images/. */
    const jsonEntries = Object.values(zip.files).filter(
      (e) => !e.dir && e.name.split("/").pop().toLowerCase() === "questions.json",
    );
    if (jsonEntries.length !== 1) {
      throw new Error("This ZIP is neither a PYPA backup nor a question archive (expected one questions.json).");
    }
    if (jsonEntries[0].name !== "questions.json") {
      throw new Error("Place questions.json at the ZIP root and keep images in an images/ folder.");
    }
    let rawQuestions;
    try {
      rawQuestions = JSON.parse(await jsonEntries[0].async("text"));
    } catch {
      throw new Error("questions.json is not valid JSON.");
    }
    if (!Array.isArray(rawQuestions)) throw new Error("questions.json must contain a list of questions.");

    const draft = emptyDraft("legacy");
    draft.papers = derivePapersFromQuestions(rawQuestions);
    const archivePaths = new Set();
    for (const entry of Object.values(zip.files)) {
      if (entry.dir) continue;
      const path = normalizeImagePath(entry.name);
      if (path.startsWith("__MACOSX/") || path.endsWith(".DS_Store") || !IMAGE_EXTENSIONS.test(path)) continue;
      const raw = await entry.async("blob");
      draft.imageEntries.push({ path, blob: raw.type ? raw : new Blob([raw], { type: mimeFor(path) }) });
      archivePaths.add(path);
    }
    // Legacy archives name images relative to the archive; attach each to the papers that use it.
    const imagesByPaper = new Map();
    for (const paper of draft.papers) {
      const used = new Set();
      rawQuestions.filter((q) => q?.paperId === paper.id).forEach((q) => localImageRefs(q).forEach((p) => used.add(p)));
      imagesByPaper.set(paper.id, new Set([...used].filter((p) => archivePaths.has(p))));
    }
    return finishBundleDraft(draft, rawQuestions, imagesByPaper);
  }

  /* ------------------------------ JSON ------------------------------ */
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new Error("This file is not valid JSON.");
  }
  if (Array.isArray(parsed)) {
    const draft = emptyDraft("legacy");
    draft.papers = derivePapersFromQuestions(parsed);
    draft.warnings.push("JSON files cannot carry images; questions that use images will be flagged for review.");
    return finishBundleDraft(draft, parsed, new Map());
  }
  if (parsed?.format === BUNDLE_FORMAT && Array.isArray(parsed.papers) && Array.isArray(parsed.questions)) {
    const draft = emptyDraft("bundle");
    draft.papers = parsed.papers;
    draft.categories = parsed.categories || [];
    draft.attempts = parsed.attempts || [];
    draft.attemptAnswers = parsed.attemptAnswers || [];
    draft.warnings.push("Data-only file: images are not included.");
    return finishBundleDraft(draft, parsed.questions, new Map());
  }
  throw new Error("Unrecognised file. Expected a PYPA backup (.zip) or a JSON list of questions.");
}