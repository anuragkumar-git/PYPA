import { sanitizeQuestionHtml } from "./lib/richText.js";

const RESPONSE_SHEET_IMAGE_ORIGIN = "https://rrb.digialm.com/";
const IMAGE_DATA_URL = /^data:image\/(png|jpe?g|webp|gif|avif|bmp|svg\+xml);base64,/i;
const IMAGE_EXTENSIONS = /\.(?:png|jpe?g|webp|gif|avif|bmp|svg)(?:[?#].*)?$/i;

function getCellQuestionHtml(cell, { removeOptionNumber = false, token = "QUESTION" } = {}) {
  if (!cell) return "";

  const clone = cell.cloneNode(true);

  // Remove invisible white text used by the response sheet.
  clone
    .querySelectorAll(
      'span[style*="color:#ffffff"], span[style*="color: #ffffff"], span[style*="color:white"]',
    )
    .forEach((span) => span.remove());

  let imageIndex = 0;

  // Replace actual question images with placeholders.
  // Do NOT remove all images before this loop.
  clone.querySelectorAll("img").forEach((img) => {
    const src = (img.getAttribute("src") || "").toLowerCase();
    const name = (img.getAttribute("name") || "").toLowerCase();

    const isMarker =
      img.classList.contains("tick") ||
      /(?:tick|cross)\.png(?:[?#]|$)/.test(src) ||
      /(?:tick|cross)\.png(?:[?#]|$)/.test(name);

    if (isMarker) {
      img.remove();
      return;
    }

    const placeholder = document.createElement("span");
    placeholder.textContent = `[[${token}_IMAGE_${imageIndex}]]`;

    img.replaceWith(placeholder);
    imageIndex++;
  });
  // Remove the source option number (e.g. "1.") without removing HTML tags.
  if (removeOptionNumber) {
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
    let node;

    while ((node = walker.nextNode())) {
      const value = node.nodeValue || "";

      if (!value.trim()) continue;

      node.nodeValue = value.replace(/^\s*(?:\d+|[A-Da-d])\s*[.)]\s*/, "");
      break;
    }
  }

  return sanitizeQuestionHtml(clone.innerHTML);
}

function getComprehensionCell(element) {
  if (!element) return null;

  const marker = Array.from(
    element.querySelectorAll("b, strong")
  ).find((node) =>
    /^Comprehension\s*:/i.test(cleanText(node.textContent))
  );

  if (!marker) return null;

  const labelCell = marker.closest("td");
  const labelRow = labelCell?.closest("tr");
  const passageRow = labelRow?.nextElementSibling;

  return passageRow?.querySelector("td[colspan]") ||
    passageRow?.querySelector("td") ||
    null;
}

function cleanText(value) {
  return String(value || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function getLabelValue(text, pattern) {
  const match = text.match(pattern);
  return match?.[1] ? cleanText(match[1]) : "";
}

function parseExamDate(value) {
  const match = String(value || "").match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : "";
}

function dataUrlToBlob(dataUrl) {
  const match = dataUrl.match(/^data:(image\/[^;,]+);base64,([\s\S]+)$/i);
  if (!match) throw new Error("Unsupported embedded image format.");
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: match[1].toLowerCase() });
}

function extensionForMime(mime) {
  return ({ "image/jpeg": "jpg", "image/svg+xml": "svg" })[mime] ||
    (mime.split("/")[1] || "png").replace("jpeg", "jpg");
}

function parseMarkValue(value) {
  const text = String(value || "").trim();
  if (/\b(no|zero|nil)\s+(?:negative\s+)?(?:marking|marks?)\b/i.test(text)) return 0;
  const match = text.match(/(-?\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?/);
  if (!match) return null;
  const numerator = Number(match[1]);
  const denominator = match[2] ? Number(match[2]) : 1;
  return denominator ? numerator / denominator : null;
}

// Digialm exports sometimes contain empty/duplicate <tr> tags before the real row.
// Find the Q-number cell itself instead of assuming the first <tr> is the question row.
function getQuestionCells(questionElement) {
  const table = questionElement.querySelector(".questionRowTbl");

  if (!table) {
    return {
      questionCell: null,
      numberCell: null,
      optionRows: [],
      comprehensionCell: null,
    };
  }

  const cells = Array.from(table.querySelectorAll("td"));

  const numberCellIndex = cells.findIndex((cell) =>
    /^Q\.?\s*\d+$/i.test(cleanText(cell.textContent)),
  );

  const questionCell =
    numberCellIndex >= 0 ? cells[numberCellIndex + 1] || null : null;

  return {
    questionCell,
    numberCell: numberCellIndex >= 0 ? cells[numberCellIndex] : null,
    optionRows: Array.from(table.querySelectorAll(".rightAns, .wrngAns")),
    comprehensionCell: getComprehensionCell(questionElement),
  };
}

function getCellTextWithoutImages(cell, { removeOptionNumber = false } = {}) {
  if (!cell) return "";
  const clone = cell.cloneNode(true);
  clone.querySelectorAll("img").forEach((img) => img.remove());
  // Some image-only questions contain invisible white text used for layout/OCR indexing.
  clone.querySelectorAll("span[style*='color:#ffffff'], span[style*='color: #ffffff'], span[style*='color:white']")
    .forEach((span) => span.remove());
  let value = cleanText(clone.textContent);
  if (removeOptionNumber) value = value.replace(/^\s*(?:\d+|[A-Da-d])\s*[.)]\s*/, "");
  return value;
}

function getNonMarkerImages(cell) {
  if (!cell) return [];
  return Array.from(cell.querySelectorAll("img")).filter((img) => {
    const src = (img.getAttribute("src") || "").toLowerCase();
    const name = (img.getAttribute("name") || "").toLowerCase();
    return !img.classList.contains("tick") &&
      !/(?:tick|cross)\.png(?:[?#]|$)/.test(src) &&
      !/(?:tick|cross)\.png(?:[?#]|$)/.test(name);
  });
}

// Preserve a remote source URL when the response sheet references a server-side image.
// The double slash after the host is intentional: the saved HTML src starts with '/'.
function resolveImageSource(img, imageOrigin = RESPONSE_SHEET_IMAGE_ORIGIN) {
  const src = String(img?.getAttribute("src") || "").trim();
  if (!src) return "";
  if (IMAGE_DATA_URL.test(src)) return src;
  if (/^https:\/\//i.test(src)) return src;
  if (src.startsWith("//")) return `https:${src}`;
  const origin = String(imageOrigin || RESPONSE_SHEET_IMAGE_ORIGIN).replace(/\/?$/, "/");
  if (src.startsWith("/")) return `${origin}${src}`;
  return `${origin}${src}`;
}


function readSheetMetadata(doc) {
  const infoText = cleanText(doc.querySelector(".main-info-pnl")?.textContent || "");
  const examGroup = getLabelValue(infoText, /Subject\s*\/\s*Exam\s*Group\s*([\s\S]*?)(?:Application Photograph|Exam Day Photograph|\* Note|$)/i);
  const dateText = getLabelValue(infoText, /Test\s*Date\s*(\d{2}\/\d{2}\/\d{4})/i);
  const time = getLabelValue(infoText, /Test\s*Time\s*([\d:]+\s*[AP]M\s*-\s*[\d:]+\s*[AP]M)/i);
  const markSchemeText = infoText.match(/Correct Answer will carry\s*([^.]+)\.\s*Incorrect Answer will carry\s*([^.]+)\./i);
  const positiveMarks = markSchemeText ? parseMarkValue(markSchemeText[1]) : 1;
  const parsedNegativeMarks = markSchemeText ? parseMarkValue(markSchemeText[2]) : 0.25;
  const negativeMarks = parsedNegativeMarks === null ? 0.25 : Math.abs(parsedNegativeMarks);
  return { examGroup, dateText, time, positiveMarks, negativeMarks, parsedDate: parseExamDate(dateText) };
}

/** Cheap header-only read, so the caller can name the paper before the full parse. */
export function peekResponseSheetMetadata(htmlText) {
  if (typeof htmlText !== "string" || !htmlText.trim()) return null;
  const doc = new DOMParser().parseFromString(htmlText, "text/html");
  if (!doc.querySelector(".question-pnl")) return null;
  const meta = readSheetMetadata(doc);
  return { examGroup: meta.examGroup, dateText: meta.dateText, date: meta.parsedDate, shift: meta.time };
}

/** Parses the common TCS iON / Digialm response-sheet HTML structure. */
export async function parseTcsIonResponseSheet(htmlText, paperId, imageOrigin = RESPONSE_SHEET_IMAGE_ORIGIN) {
  if (typeof htmlText !== "string" || !htmlText.trim()) {
    throw new Error("The selected HTML response sheet is empty.");
  }

  const doc = new DOMParser().parseFromString(htmlText, "text/html");
  const questionElements = Array.from(doc.querySelectorAll(".question-pnl"));
  if (!questionElements.length) {
    throw new Error("This HTML does not look like a supported TCS iON / Digialm response sheet.");
  }
  if (questionElements.length > 20000) {
    throw new Error("The response sheet contains too many questions to import safely.");
  }

  const sheetMeta = readSheetMetadata(doc);
  const { examGroup, dateText, time, positiveMarks, negativeMarks, parsedDate } = sheetMeta;

  const imageEntries = [];
  const questionIssues = [];
  const questions = [];

  async function storeImage(img, questionNumber, slot) {
    const src = resolveImageSource(img, imageOrigin);
    if (!src) return { path: null, issue: `${slot} image has no usable source` };

    if (IMAGE_DATA_URL.test(src)) {
      const blob = dataUrlToBlob(src);
      const extension = extensionForMime(blob.type);
      const safePaperId = String(paperId).replace(/[^a-zA-Z0-9_-]+/g, "-");
      const path = `images/${safePaperId}/response-q${questionNumber}-${slot}.${extension}`;
      imageEntries.push({ path, blob });
      return { path, issue: "" };
    }

    // Keep the fully-qualified link in the question record. It remains visible/editable
    // even when the remote host is unavailable later.
    return { path: src, issue: "" };
  }

  for (let index = 0; index < questionElements.length; index++) {
    const element = questionElements[index];
    const { questionCell, numberCell, optionRows, comprehensionCell, } = getQuestionCells(element);
    const numberMatch = cleanText(numberCell?.textContent).match(/Q\.?\s*(\d+)/i);
    const questionNumber = numberMatch ? Number(numberMatch[1]) : index + 1;
    const localIssues = [];

    if (optionRows.length !== 4) localIssues.push(`Expected four options but found ${optionRows.length}`);

    const comprehensionText = comprehensionCell
      ? getCellTextWithoutImages(comprehensionCell).trim()
      : "";
    const questionText = getCellTextWithoutImages(questionCell);

    // The passage and the stem are stored separately (comprehension* vs question*); the shared
    // renderer shows the passage above the stem. Each has its own image token namespace.
    const comprehensionHtml = comprehensionCell
      ? getCellQuestionHtml(comprehensionCell, { token: "PASSAGE" })
      : "";
    const questionHtml = getCellQuestionHtml(questionCell);
    const question = questionText;

    const comprehensionImagePaths = [];
    const passageImages = getNonMarkerImages(comprehensionCell);
    for (let imageIndex = 0; imageIndex < passageImages.length; imageIndex++) {
      const stored = await storeImage(passageImages[imageIndex], questionNumber, `passage-${imageIndex + 1}`);
      if (stored.path) comprehensionImagePaths.push(stored.path);
      if (stored.issue) localIssues.push(stored.issue);
    }

    const questionImages = getNonMarkerImages(questionCell);
    const questionImagePaths = [];
    for (let imageIndex = 0; imageIndex < questionImages.length; imageIndex++) {
      const stored = await storeImage(questionImages[imageIndex], questionNumber, `question-${imageIndex + 1}`);
      if (stored.path) questionImagePaths.push(stored.path);
      if (stored.issue) localIssues.push(stored.issue);
    }
    const questionImage = questionImagePaths[0] || null;

    const options = [];
    const optionHtml = [];
    const optionImageSources = [];
    for (let optionIndex = 0; optionIndex < 4; optionIndex++) {
      const optionRow = optionRows[optionIndex];
      if (!optionRow) {
        options.push("");
        optionHtml.push("");
        optionImageSources.push("");
        continue;
      }
      const optionText = getCellTextWithoutImages(optionRow, { removeOptionNumber: true });
      const optionHtmlPart = getCellQuestionHtml(optionRow, { removeOptionNumber: true, token: "OPTION" });
      const optionImages = getNonMarkerImages(optionRow);
      if (optionImages.length > 1) {
        localIssues.push(`Option ${optionIndex + 1} contains multiple images; the current PYPA option format supports one image`);
        options.push(optionText);
        optionHtml.push(optionHtmlPart);
        optionImageSources.push("");
      } else if (optionImages.length === 1 && !optionText) {
        const stored = await storeImage(optionImages[0], questionNumber, `option-${optionIndex + 1}`);
        options.push(stored.path || "");
        optionHtml.push("");
        optionImageSources.push("");
        if (stored.issue) localIssues.push(`Option ${optionIndex + 1}: ${stored.issue}`);
      } else if (optionImages.length === 1 && optionText) {
        // Existing schema has one string per option. Keep its text and store the image
        // separately as optional source metadata so the view can display both.
        const stored = await storeImage(optionImages[0], questionNumber, `option-${optionIndex + 1}`);
        options.push(optionText);
        optionHtml.push(optionHtmlPart);
        optionImageSources.push(stored.path || "");
        if (stored.issue) localIssues.push(`Option ${optionIndex + 1}: ${stored.issue}`);
      } else {
        options.push(optionText);
        optionHtml.push(optionHtmlPart);
        optionImageSources.push("");
      }
    }

    const correctAnswerIndex = optionRows.findIndex((row) => row.classList.contains("rightAns"));
    if (correctAnswerIndex < 0 || correctAnswerIndex > 3) {
      localIssues.push("Official correct answer could not be identified from the green right-answer marker");
    }

    const menuText = cleanText(element.querySelector(".menu-tbl")?.textContent || "");
    const questionId = menuText.match(/Question\s*ID\s*:\s*(\d+)/i)?.[1] || "";
    const chosenOptionMatch = menuText.match(/Chosen\s*Option\s*:\s*([A-D]|\d+)/i);
    const chosenOptionValue = chosenOptionMatch?.[1]?.toUpperCase() || "";

    let originalChosenOptionIndex = null;

    if (/^[A-D]$/.test(chosenOptionValue)) {
      originalChosenOptionIndex = chosenOptionValue.charCodeAt(0) - 65;
    } else if (/^[1-4]$/.test(chosenOptionValue)) {
      originalChosenOptionIndex = Number(chosenOptionValue) - 1;
    }
    const status = menuText.match(/Status\s*:\s*([\s\S]*?)(?:Chosen\s*Option\s*:|$)/i)?.[1].trim() || "";

    // Image-only prompts still need a non-empty stem in PYPA's current text-first schema.
    // const question = questionText || (questionImage ? "Image-based question — inspect the attached image." : "");
    const sectionLabel = cleanText(
      element.closest(".section-cntnr")?.querySelector(":scope > .section-lbl")?.textContent ||
      element.closest(".section-cntnr")?.querySelector(".section-lbl")?.textContent ||
      "",
    ).replace(/^Section\s*:\s*/i, "");

    // Section label becomes subject; fall back if unavailable.
    const subject = sectionLabel || examGroup || "General";

    // Always use Mixed topics.
    const topic = "Mixed topics";

    questions.push({
      id: `${paperId}-Q${String(questionNumber).padStart(3, "0")}`,
      paperId,
      paperFile: "",
      date: parsedDate,
      shift: time,
      questionNumber,
      question,
      questionHtml,
      subject,
      topic,
      options,
      optionHtml,
      optionImageSources,
      correctAnswerIndex: correctAnswerIndex >= 0 ? correctAnswerIndex : null,
      correctAnswer: correctAnswerIndex >= 0 ? options[correctAnswerIndex] || "" : "",
      comprehension: comprehensionText,
      comprehensionHtml,
      comprehensionImages: comprehensionImagePaths,
      questionImage,
      questionImages: questionImagePaths,
      questionImageNotRequired: questionImagePaths.length === 0,
      notes: "",
      starred: false,
      // A green rightAns marker is the response sheet's official answer key.
      answerValidation: correctAnswerIndex >= 0 ? "source-key-verified" : "source-key-unverified",
      verified: correctAnswerIndex >= 0,
      visualReviewNeeded: localIssues.length > 0,
      practiceReady:
        localIssues.length === 0 &&
        Boolean(question || questionHtml || questionImagePaths.length > 0 || comprehensionImagePaths.length > 0) &&
        options.length === 4 &&
        options.every(Boolean) &&
        correctAnswerIndex >= 0,
      reviewReasons: localIssues,
      source: {
        provider: "TCS iON / Digialm",
        questionId,
        originalStatus: cleanText(status),
        originalChosenOptionIndex,
      },
    });

    if (localIssues.length) questionIssues.push({ questionNumber, reasons: localIssues });
  }

  const responseAnalytics = questions.reduce((stats, question) => {
    const chosen = question.source?.originalChosenOptionIndex;
    if (!Number.isInteger(chosen) || chosen < 0 || chosen > 3) {
      stats.unattempted += 1;
      return stats;
    }

    stats.attempted += 1;
    if (!Number.isInteger(question.correctAnswerIndex) || question.correctAnswerIndex < 0 || question.correctAnswerIndex > 3) {
      stats.notEvaluable += 1;
    } else if (chosen === question.correctAnswerIndex) {
      stats.correct += 1;
    } else {
      stats.wrong += 1;
    }
    return stats;
  }, { total: questions.length, attempted: 0, correct: 0, wrong: 0, unattempted: 0, notEvaluable: 0 });

  const scoreAvailable = Number.isFinite(positiveMarks) && Number.isFinite(negativeMarks);
  const marksAwarded = scoreAvailable
    ? responseAnalytics.correct * positiveMarks - responseAnalytics.wrong * negativeMarks
    : null;
  const maximumMarks = Number.isFinite(positiveMarks)
    ? questions.length * positiveMarks
    : null;

  return {
    questions,
    imageEntries,
    metadata: {
      examGroup,
      date: parsedDate,
      dateText,
      shift: time,
      positiveMarks: Number.isFinite(positiveMarks) ? positiveMarks : null,
      negativeMarks: Number.isFinite(negativeMarks) ? negativeMarks : null,
      totalQuestions: questions.length,
      responseAnalytics: {
        ...responseAnalytics,
        positiveMarks: Number.isFinite(positiveMarks) ? positiveMarks : null,
        negativeMarks: Number.isFinite(negativeMarks) ? negativeMarks : null,
        marksAwarded,
        maximumMarks,
        scoreAvailable,
        scoreComplete: scoreAvailable && responseAnalytics.notEvaluable === 0,
      },
    },
    questionIssues,
  };
}
