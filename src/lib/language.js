/**
 * Bilingual questions.
 *
 * A question's own fields hold its primary language (`lang`: "en" or "gu"). An English question printed with a Gujarati
 * twin (answer-key imports) also carries `translations.gu` with the same field names. Showing a question in a chosen
 * language is therefore just "overlay the translation if there is one"; everything else (renderer, exam) stays unchanged.
 */
export const LANGUAGES = {
  en: { code: "en", label: "English", native: "English", short: "EN" },
  gu: { code: "gu", label: "Gujarati", native: "ગુજરાતી", short: "ગુ" },
};

const OVERLAY_FIELDS = [
  "question",
  "questionHtml",
  "questionImages",
  "questionImage",
  "options",
  "optionHtml",
  "optionImageSources",
  "comprehension",
  "comprehensionImages",
];

export const hasTranslation = (q, lang = "gu") => Boolean(q?.translations?.[lang]);

/** Languages a paper can be shown in (English first). Derived from its questions, so it is always accurate. */
export function paperLanguages(questions) {
  const found = new Set();
  for (const q of questions) {
    found.add(q.lang || "en");
    Object.keys(q.translations || {}).forEach((code) => found.add(code));
  }
  return ["en", "gu"].filter((code) => found.has(code));
}

/** A paper is bilingual when at least one question can be switched between languages. */
export const isBilingual = (questions) => questions.some((q) => hasTranslation(q));

/** The question as it should be displayed in `lang` (falls back to its own language when it has no translation). */
export function localizeQuestion(q, lang) {
  const t = lang && lang !== (q.lang || "en") ? q.translations?.[lang] : null;
  if (!t) return q;
  const view = { ...q };
  for (const key of OVERLAY_FIELDS) if (t[key] !== undefined) view[key] = t[key];
  view.source = { ...(q.source || {}), hasQuestionSnapshot: Boolean(t.hasQuestionSnapshot) };
  view.displayLang = lang;
  return view;
}
