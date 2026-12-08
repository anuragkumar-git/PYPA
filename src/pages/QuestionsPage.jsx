import { useLibrary } from "../state/LibraryContext.jsx";
import QuestionBrowser from "../features/questions/QuestionBrowser.jsx";

export default function QuestionsPage({ query }) {
  const library = useLibrary();
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Question bank</h1>
          <p className="muted">
            Every question from every paper. Filter by subject, topic or how you did last time — open the Papers page to add questions to a specific paper.
          </p>
        </div>
      </header>
      {library.questions.length === 0 && library.papers.length === 0 ? (
        <p className="muted">Add a paper first and its questions will appear here.</p>
      ) : (
        <QuestionBrowser initialStatus={query.get("status") || "all"} />
      )}
    </div>
  );
}
