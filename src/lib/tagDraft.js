/**
 * Unfinished tagging is kept in localStorage, one draft per paper, so an accidental close, a reload or a
 * browser that discards the tab while you are in the AI chat does not cost you the reply you pasted.
 */
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const key = (paperId) => `pypa-tag-draft-v1:${paperId}`;

export function loadTagDraft(paperId) {
  try {
    const draft = JSON.parse(localStorage.getItem(key(paperId)) || "null");
    if (!draft || draft.v !== 1 || Date.now() - draft.savedAt > MAX_AGE_MS) return null;
    if (!draft.syllabus?.text || !String(draft.reply || "").trim()) return null;
    return draft;
  } catch {
    return null;
  }
}

/** Returns false when the browser refused to store it (private mode, quota). */
export function saveTagDraft(paperId, draft) {
  try {
    localStorage.setItem(key(paperId), JSON.stringify({ v: 1, savedAt: Date.now(), ...draft }));
    return true;
  } catch {
    return false;
  }
}

export function clearTagDraft(paperId) {
  try {
    localStorage.removeItem(key(paperId));
  } catch {
    /* nothing to clear */
  }
}
