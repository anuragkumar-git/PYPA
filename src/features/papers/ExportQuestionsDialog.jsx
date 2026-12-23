import { useState } from "react";
import { useLibrary } from "../../state/LibraryContext.jsx";
import { useToast } from "../../ui/Feedback.jsx";
import Modal from "../../ui/Modal.jsx";
import { Spinner } from "../../ui/Primitives.jsx";
import { Download } from "../../ui/icons.js";
import { downloadQuestions } from "../../lib/questionExport.js";
import { filterByScope } from "../../lib/questionScope.js";
import ScopePicker, { Check } from "./ScopePicker.jsx";
import { pluralize } from "../../lib/format.js";

/** Pick papers (one, several or all), then subjects/topics, then download. */
export default function ExportQuestionsDialog({ paperId = null, onClose }) {
  const library = useLibrary();
  const toast = useToast();
  const allIds = library.paperList.map((p) => p.id);
  const [paperIds, setPaperIds] = useState(() => new Set(paperId ? [paperId] : allIds));
  const [picked, setPicked] = useState(() => new Set()); // topic keys; empty = everything
  const [format, setFormat] = useState("md");
  const [lang, setLang] = useState("en");
  const [answers, setAnswers] = useState(true);
  const [notes, setNotes] = useState(true);
  const [busy, setBusy] = useState(false);

  const pool = library.questions.filter((q) => paperIds.has(q.paperId));
  const matches = filterByScope(library.questions, paperIds, picked);

  const run = async () => {
    setBusy(true);
    try {
      const result = await downloadQuestions({ questions: matches, papers: library.paperList, format, lang, answers, notes });
      toast.success(`Exported ${pluralize(result.questions, "question")}.${result.missing ? ` ${pluralize(result.missing, "image")} could not be found.` : ""}`);
      onClose();
    } catch (error) {
      toast.error(error.message || "Export failed.");
      setBusy(false);
    }
  };

  return (
    <Modal
      size="md"
      title="Export questions"
      description="Choose papers and topics. Leave all topics unticked to export every question."
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-primary" onClick={run} disabled={busy || !matches.length}>
          {busy ? <Spinner /> : <Download size={16} />} Export {pluralize(matches.length, "question")}
        </button>
      }
    >
      <ScopePicker papers={library.paperList} questions={library.questions} paperIds={paperIds} setPaperIds={setPaperIds} picked={picked} setPicked={setPicked} />

      <div className="toolbar">
        <select aria-label="File format" value={format} onChange={(e) => setFormat(e.target.value)}>
          <option value="md">Markdown (best for AI chat)</option>
          <option value="json">JSON</option>
        </select>
        {pool.some((q) => q.translations?.gu) && (
          <select aria-label="Language" value={lang} onChange={(e) => setLang(e.target.value)}>
            <option value="en">Original</option>
            <option value="gu">ગુજરાતી where available</option>
          </select>
        )}
      </div>
      <Check label="Include correct answers" checked={answers} onChange={setAnswers} />
      <Check label="Include my explanations / notes" checked={notes} onChange={setNotes} />
    </Modal>
  );
}
