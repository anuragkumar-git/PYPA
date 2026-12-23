export const CUSTOM_ID = "custom"; // paperId of a mixed-paper exam
export const topicKey = (q) => JSON.stringify([q.subject || "", q.topic || ""]);

/** Questions from the chosen papers, narrowed to the ticked topics (none ticked = all). */
export function filterByScope(questions, paperIds, picked) {
  const pool = questions.filter((q) => paperIds.has(q.paperId));
  return picked.size ? pool.filter((q) => picked.has(topicKey(q))) : pool;
}
