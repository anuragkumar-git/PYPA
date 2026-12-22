import { useState } from "react";
import Modal from "../../ui/Modal.jsx";
import { useToast } from "../../ui/Feedback.jsx";
import useUnsavedGuard from "../../ui/useUnsavedGuard.js";
import { useLibrary } from "../../state/LibraryContext.jsx";
import PaperDetailsForm from "./PaperDetailsForm.jsx";

/** Edit a paper's title / date / shift. Asks before throwing away edits. */
export default function EditPaperDialog({ paper, onClose }) {
  const library = useLibrary();
  const toast = useToast();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const confirmClose = useUnsavedGuard(dirty && !saving, { message: "You have unsaved changes to this paper's details." });
  const requestClose = async () => {
    if (await confirmClose()) onClose();
  };

  return (
    <Modal size="sm" title="Edit paper details" onClose={requestClose} dismissible={!saving}>
      <PaperDetailsForm
        initial={paper}
        submitLabel="Save"
        busy={saving}
        onCancel={requestClose}
        onDirtyChange={setDirty}
        onSubmit={async (values) => {
          setSaving(true);
          try {
            await library.updatePaper(paper.id, values);
            toast.success("Paper updated.");
            onClose();
          } catch (error) {
            toast.error(error.message);
            setSaving(false);
          }
        }}
      />
    </Modal>
  );
}
