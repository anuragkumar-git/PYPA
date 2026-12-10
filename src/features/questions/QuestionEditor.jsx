import { useEffect, useMemo, useRef, useState } from "react";
import Modal from "../../ui/Modal.jsx";
import { Field, NotesPreview } from "../../ui/Primitives.jsx";
import { useConfirm, useToast } from "../../ui/Feedback.jsx";
import { AlertTriangle, ImageIcon, Plus, Trash2 } from "../../ui/icons.js";
import RichTextField from "../../components/RichTextField.jsx";
import StoredImage from "../../components/StoredImage.jsx";
import { useLibrary } from "../../state/LibraryContext.jsx";
import { IMAGE_ACCEPT, LABELS } from "../../lib/constants.js";
import {
  hasRichFormatting,
  htmlToText,
  textToHtml,
} from "../../lib/richText.js";
import { newImagePath, validateImageFile } from "../../lib/images.js";
import {
  isImagePath,
  makeQuestionId,
  nextQuestionNumber,
  normalizeQuestion,
} from "../../lib/schema.js";

/* --------------------------------- draft --------------------------------- */

const slot = (path) => ({ key: path, path, blob: null, preview: null });

const optionDraft = (text, optionHtml, imageSource) => {
  const html = (optionHtml || "").replace(
    /\[\[QUESTION_IMAGE_(\d+)\]\]/g,
    "[[OPTION_IMAGE_$1]]",
  );
  const imageOnly = !optionHtml && isImagePath(text);
  return {
    html: html || (imageOnly ? "" : textToHtml(text)),
    image: imageSource ? slot(imageSource) : imageOnly ? slot(text) : null,
  };
};

const emptyGu = () => ({
  stemHtml: "",
  stemImages: [],
  options: LABELS.map(() => ({ html: "", image: null })),
  snapshot: false,
});

/** Draft of a stored translation (same field names as a question, see lib/language.js). */
const guDraft = (t) => ({
  stemHtml: t.questionHtml || textToHtml(t.question),
  stemImages: (t.questionImages?.length
    ? t.questionImages
    : t.questionImage
      ? [t.questionImage]
      : []
  ).map(slot),
  options: LABELS.map((_, i) =>
    optionDraft(
      t.options?.[i] || "",
      t.optionHtml?.[i],
      t.optionImageSources?.[i],
    ),
  ),
  snapshot: Boolean(t.hasQuestionSnapshot),
});

function initialDraft(question, nextNumber, defaults) {
  if (!question) {
    return {
      number: nextNumber,
      lang: defaults.lang || "en",
      subject: defaults.subject || "",
      topic: defaults.topic || "",
      stemHtml: "",
      stemImages: [],
      passageHtml: "",
      passageImages: [],
      options: LABELS.map(() => ({ html: "", image: null })),
      gu: null,
      correct: null,
      notes: "",
      reviewed: false,
      snapshot: false,
    };
  }
  const q = question;
  return {
    number: q.questionNumber,
    lang: q.lang === "gu" ? "gu" : "en",
    subject: q.subject || "",
    topic: q.topic || "",
    stemHtml: q.questionHtml || textToHtml(q.question),
    stemImages: (q.questionImages?.length
      ? q.questionImages
      : q.questionImage
        ? [q.questionImage]
        : []
    ).map(slot),
    passageHtml: q.comprehensionHtml || textToHtml(q.comprehension),
    passageImages: (q.comprehensionImages || []).map(slot),
    options: LABELS.map((_, i) =>
      optionDraft(
        q.options?.[i] || "",
        q.optionHtml?.[i],
        q.optionImageSources?.[i],
      ),
    ),
    gu: q.translations?.gu ? guDraft(q.translations.gu) : null,
    correct: Number.isInteger(q.correctAnswerIndex)
      ? q.correctAnswerIndex
      : null,
    notes: q.notes || "",
    reviewed: false,
    snapshot: Boolean(q.source?.hasQuestionSnapshot),
  };
}

/* ------------------------------ small pieces ------------------------------ */

function SlotThumb({ paperId, item }) {
  return item.preview ? (
    <img className="thumb-img" src={item.preview} alt="" />
  ) : (
    <StoredImage paperId={paperId} path={item.path} className="thumb-img" />
  );
}

function ImageStrip({
  paperId,
  slots,
  onAdd,
  onRemove,
  onPlace,
  addLabel = "Add image",
}) {
  const inputRef = useRef(null);
  return (
    <div className="image-strip">
      {slots.map((item, index) => (
        <figure className="thumb" key={item.key}>
          <SlotThumb paperId={paperId} item={item} />
          <figcaption>
            <span>Image {index + 1}</span>
            <span className="thumb-actions">
              {onPlace && (
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => onPlace(index)}
                >
                  Place in text
                </button>
              )}
              <button
                type="button"
                className="link-btn danger"
                onClick={() => onRemove(index)}
              >
                Remove
              </button>
            </span>
          </figcaption>
        </figure>
      ))}
      <input
        ref={inputRef}
        type="file"
        hidden
        multiple
        accept={IMAGE_ACCEPT}
        onChange={(event) => {
          onAdd(Array.from(event.target.files || []));
          event.target.value = "";
        }}
      />
      <button
        type="button"
        className="btn btn-quiet"
        onClick={() => inputRef.current?.click()}
      >
        <ImageIcon size={15} /> {addLabel}
      </button>
    </div>
  );
}

function CategorySelect({
  label,
  value,
  newValue,
  onChange,
  onNewChange,
  options,
  emptyLabel,
  disabled,
}) {
  return (
    <Field label={label}>
      {(id) => (
        <>
          <select
            id={id}
            value={value}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
          >
            <option value="">{emptyLabel}</option>
            {options.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
            <option value="__new__">+ Create new…</option>
          </select>
          {value === "__new__" && (
            <input
              className="mt-2"
              autoFocus
              value={newValue}
              maxLength={80}
              placeholder={`New ${label.toLowerCase()} name`}
              aria-label={`New ${label.toLowerCase()} name`}
              onChange={(event) => onNewChange(event.target.value)}
            />
          )}
        </>
      )}
    </Field>
  );
}

/* --------------------------------- editor --------------------------------- */

/**
 * Create / edit a question. One form for both, writing the same canonical schema the
 * importers produce, so a hand-made question renders exactly like an imported one.
 */
export default function QuestionEditor({
  paperId,
  question = null,
  defaults = {},
  onClose,
  onSaved,
}) {
  const library = useLibrary();
  const toast = useToast();
  const confirm = useConfirm();
  const isNew = !question;

  const suggestedNumber = useMemo(
    () => nextQuestionNumber(library.questions, paperId),
    // Only matters when creating; recomputed after each "save & add another".
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [library.questions.length, paperId],
  );

  const [formKey, setFormKey] = useState(0);
  const [draft, setDraft] = useState(() =>
    initialDraft(question, suggestedNumber, defaults),
  );
  const [newSubject, setNewSubject] = useState("");
  const [newTopic, setNewTopic] = useState("");
  const [errors, setErrors] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  // Latest rich-text output lives in refs so typing never re-renders the editors.
  const html = useRef({
    stem: draft.stemHtml,
    passage: draft.passageHtml,
    options: draft.options.map((o) => o.html),
    guStem: draft.gu?.stemHtml || "",
    guOptions: draft.gu
      ? draft.gu.options.map((o) => o.html)
      : LABELS.map(() => ""),
  });
  const stemRef = useRef(null);
  const guStemRef = useRef(null);
  const guOptionRefs = useRef([]);
  const passageRef = useRef(null);
  const optionRefs = useRef([]);
  const previews = useRef(new Set());

  useEffect(() => {
    const urls = previews.current;
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const patch = (changes) => {
    setDraft((d) => ({ ...d, ...changes }));
    setDirty(true);
  };

  const resolvedSubject =
    draft.subject === "__new__" ? newSubject.trim() : draft.subject;
  const resolvedTopic =
    draft.topic === "__new__" ? newTopic.trim() : draft.topic;
  const topicOptions = library.topicsBySubject.get(resolvedSubject) || [];

  /* ---- images ---- */
  const makeSlots = (files, hint) => {
    const created = [];
    for (const file of files) {
      const problem = validateImageFile(file);
      if (problem) {
        toast.error(problem);
        continue;
      }
      const preview = URL.createObjectURL(file);
      previews.current.add(preview);
      const path = newImagePath(paperId, hint, file);
      created.push({ key: path, path, blob: file, preview });
    }
    return created;
  };
  const dropPreview = (item) => {
    if (item?.preview) {
      URL.revokeObjectURL(item.preview);
      previews.current.delete(item.preview);
    }
  };

  const addImages = (field, hint) => (files) => {
    const created = makeSlots(files, hint);
    if (created.length) patch({ [field]: [...draft[field], ...created] });
  };
  const removeImage = (field, ref) => (index) => {
    dropPreview(draft[field][index]);
    ref.current?.removeImage(index);
    patch({ [field]: draft[field].filter((_, i) => i !== index) });
  };

  const setOptionImage = (index, files) => {
    const [created] = makeSlots(files.slice(0, 1), `opt${LABELS[index]}`);
    if (!created) return;
    const options = draft.options.map((o, i) => {
      if (i !== index) return o;
      dropPreview(o.image);
      return { ...o, image: created };
    });
    patch({ options });
  };
  const clearOptionImage = (index) => {
    optionRefs.current[index]?.removeImage(0);
    patch({
      options: draft.options.map((o, i) => {
        if (i !== index) return o;
        dropPreview(o.image);
        return { ...o, image: null };
      }),
    });
  };

  /* ---- Gujarati version (create / edit / delete) ---- */
  const patchGu = (changes) => patch({ gu: { ...draft.gu, ...changes } });
  const enableGu = () => {
    html.current.guStem = "";
    html.current.guOptions = LABELS.map(() => "");
    patch({ gu: emptyGu() });
  };
  const removeGu = async () => {
    const ok = await confirm({
      title: "Remove Gujarati version?",
      message:
        "The Gujarati text and images of this question will be deleted when you save. The English question is not affected.",
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!ok) return;
    draft.gu.stemImages.forEach(dropPreview);
    draft.gu.options.forEach((o) => dropPreview(o.image));
    html.current.guStem = "";
    html.current.guOptions = LABELS.map(() => "");
    patch({ gu: null });
  };
  const addGuImages = (files) => {
    const created = makeSlots(files, "guq");
    if (created.length)
      patchGu({ stemImages: [...draft.gu.stemImages, ...created] });
  };
  const removeGuImage = (index) => {
    dropPreview(draft.gu.stemImages[index]);
    guStemRef.current?.removeImage(index);
    patchGu({ stemImages: draft.gu.stemImages.filter((_, i) => i !== index) });
  };
  const setGuOptionImage = (index, files) => {
    const [created] = makeSlots(files.slice(0, 1), `guopt${LABELS[index]}`);
    if (!created) return;
    patchGu({
      options: draft.gu.options.map((o, i) => {
        if (i !== index) return o;
        dropPreview(o.image);
        return { ...o, image: created };
      }),
    });
  };
  const clearGuOptionImage = (index) => {
    guOptionRefs.current[index]?.removeImage(0);
    patchGu({
      options: draft.gu.options.map((o, i) => {
        if (i !== index) return o;
        dropPreview(o.image);
        return { ...o, image: null };
      }),
    });
  };

  /* ---- validation + build ---- */
  const validate = () => {
    const found = {};
    const stemText = htmlToText(html.current.stem);
    if (!stemText && !draft.stemImages.length && !draft.passageImages.length) {
      found.stem = "Add question text or at least one image.";
    }
    const optionErrors = LABELS.map((_, i) => {
      const hasText = Boolean(htmlToText(html.current.options[i]));
      return hasText || draft.options[i].image ? "" : "This option is empty.";
    });
    if (optionErrors.some(Boolean)) found.options = optionErrors;
    if (draft.gu) {
      if (!htmlToText(html.current.guStem) && !draft.gu.stemImages.length) {
        found.guStem =
          "Add the Gujarati question text or an image, or remove the Gujarati version.";
      }
      const guErrors = LABELS.map((_, i) =>
        htmlToText(html.current.guOptions[i]) || draft.gu.options[i].image
          ? ""
          : "This option is empty.",
      );
      if (guErrors.some(Boolean)) found.guOptions = guErrors;
    }
    if (draft.correct === null) found.correct = "Select the correct option.";
    const number = Number(draft.number);
    if (!Number.isInteger(number) || number < 1)
      found.number = "Use a whole number from 1.";
    else if (
      library.questions.some(
        (q) =>
          q.paperId === paperId &&
          q.questionNumber === number &&
          q.id !== question?.id,
      )
    ) {
      found.number = `Q${number} already exists in this paper.`;
    }
    if (draft.subject === "__new__" && !newSubject.trim())
      found.subject = "Enter a subject name.";
    if (draft.topic === "__new__" && !newTopic.trim())
      found.topic = "Enter a topic name.";
    return found;
  };

  useEffect(() => {
    if (submitted) setErrors(validate());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, newSubject, newTopic, submitted]);

  const buildRecord = () => {
    const stemHtml = html.current.stem;
    const passageHtml = html.current.passage;
    // image-only option: the path is the option; text + image: the image goes to optionImageSources
    const buildOptions = (rawList, drafts) => {
      const out = { options: [], optionHtml: [], optionImageSources: [] };
      LABELS.forEach((_, i) => {
        const raw = rawList[i];
        const text = htmlToText(raw);
        const image = drafts[i].image?.path || null;
        if (image && !text) {
          out.options.push(image);
          out.optionHtml.push("");
          out.optionImageSources.push(null);
        } else {
          out.options.push(text);
          out.optionHtml.push(hasRichFormatting(raw) ? raw : "");
          out.optionImageSources.push(image);
        }
      });
      return out;
    };
    const { options, optionHtml, optionImageSources } = buildOptions(
      html.current.options,
      draft.options,
    );

    const translations = { ...(question?.translations || {}) };
    if (draft.gu && draft.lang !== "gu") {
      const guStem = html.current.guStem;
      translations.gu = {
        question: htmlToText(guStem),
        questionHtml: hasRichFormatting(guStem) ? guStem : "",
        questionImages: draft.gu.stemImages.map((x) => x.path),
        questionImage: draft.gu.stemImages[0]?.path || null,
        ...buildOptions(html.current.guOptions, draft.gu.options),
        hasQuestionSnapshot: draft.gu.snapshot,
      };
    } else delete translations.gu;

    const number = Number(draft.number);
    const base = question ? { ...question } : {};
    return {
      ...base,
      id: question?.id || makeQuestionId(paperId, number),
      paperId,
      questionNumber: number,
      lang: draft.lang,
      translations,
      // flat fields of the early answer-key prototype are superseded by translations.gu: clear them so a deleted
      // translation cannot be revived from them
      hasGujarati: undefined,
      question_guj_text: undefined,
      question_guj_images: undefined,
      question_guj_image: undefined,
      options_guj_text: undefined,
      option_guj_image_sources: undefined,
      subject: resolvedSubject,
      topic: resolvedSubject ? resolvedTopic : "",
      question: htmlToText(stemHtml),
      questionHtml: hasRichFormatting(stemHtml) ? stemHtml : "",
      questionImages: draft.stemImages.map((s) => s.path),
      questionImage: draft.stemImages[0]?.path || null,
      comprehension: htmlToText(passageHtml),
      comprehensionHtml: hasRichFormatting(passageHtml) ? passageHtml : "",
      comprehensionImages: draft.passageImages.map((s) => s.path),
      options,
      optionHtml,
      optionImageSources,
      correctAnswerIndex: draft.correct,
      correctAnswer: "",
      notes: draft.notes.trim(),
      source: {
        ...(question?.source || { provider: "manual" }),
        hasQuestionSnapshot: draft.snapshot,
      },
      answerValidation: question?.answerValidation || "manual",
    };
  };

  const save = async (addAnother = false) => {
    setSubmitted(true);
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length) {
      toast.error("Please fix the highlighted fields.");
      return;
    }
    setSaving(true);
    try {
      const normalized = normalizeQuestion(buildRecord(), 0, {
        keepFlags: !draft.reviewed,
      });
      const entries = [
        ...draft.stemImages,
        ...draft.passageImages,
        ...draft.options.map((o) => o.image).filter(Boolean),
        ...(draft.gu && draft.lang !== "gu"
          ? [
              ...draft.gu.stemImages,
              ...draft.gu.options.map((o) => o.image).filter(Boolean),
            ]
          : []),
      ]
        .filter((s) => s.blob)
        .map((s) => ({ path: s.path, blob: s.blob }));
      const saved = await library.saveQuestion(normalized, entries);
      toast.success(
        isNew
          ? `Question ${saved.questionNumber} added.`
          : `Question ${saved.questionNumber} saved.`,
      );
      if (addAnother) {
        previews.current.forEach((url) => URL.revokeObjectURL(url));
        previews.current.clear();
        const next = initialDraft(null, saved.questionNumber + 1, {
          subject: saved.subject,
          topic: saved.topic,
          lang: saved.lang,
        });
        html.current = {
          stem: "",
          passage: "",
          options: next.options.map(() => ""),
          guStem: "",
          guOptions: LABELS.map(() => ""),
        };
        setDraft(next);
        setNewSubject("");
        setNewTopic("");
        setSubmitted(false);
        setErrors({});
        setDirty(false);
        setFormKey((k) => k + 1);
        onSaved?.(saved, { addAnother: true });
      } else {
        setDirty(false);
        onSaved?.(saved, { addAnother: false });
        onClose();
      }
    } catch (error) {
      toast.error(error.message || "Could not save the question.");
    } finally {
      setSaving(false);
    }
  };

  const requestClose = async () => {
    if (dirty) {
      const ok = await confirm({
        title: "Discard changes?",
        message: "You have unsaved changes in this question.",
        confirmLabel: "Discard",
        tone: "danger",
      });
      if (!ok) return;
    }
    onClose();
  };

  const flagged = Boolean(
    question &&
    (question.visualReviewNeeded || question.practiceReady === false),
  );
  const errorCount = Object.keys(errors).length;

  return (
    <Modal
      size="xl"
      title={
        isNew ? "Add question" : `Edit question ${question.questionNumber}`
      }
      description={
        isNew
          ? "Questions are saved to this paper in the same format imported ones use."
          : undefined
      }
      onClose={requestClose}
      dismissible={!saving}
      footer={
        <>
          <button
            type="button"
            className="btn"
            onClick={requestClose}
            disabled={saving}
          >
            Cancel
          </button>
          {isNew && (
            <button
              type="button"
              className="btn"
              onClick={() => save(true)}
              disabled={saving}
            >
              <Plus size={15} /> Save &amp; add another
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => save(false)}
            disabled={saving}
          >
            {saving ? "Saving…" : isNew ? "Add question" : "Save changes"}
          </button>
        </>
      }
    >
      <div className="editor" key={formKey}>
        {submitted && errorCount > 0 && (
          <div className="callout callout-danger" role="alert">
            <AlertTriangle size={16} /> {errorCount} field
            {errorCount > 1 ? "s need" : " needs"} attention.
          </div>
        )}

        {flagged && (
          <div className="callout callout-warn">
            <AlertTriangle size={16} />
            <div>
              <strong>
                This question is excluded from exams until it is reviewed.
              </strong>
              {question.reviewReasons?.length > 0 && (
                <ul>
                  {question.reviewReasons.slice(0, 5).map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              )}
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={draft.reviewed}
                  onChange={(e) => patch({ reviewed: e.target.checked })}
                />
                <span>
                  I have checked the text, options and answer — mark it ready
                </span>
              </label>
            </div>
          </div>
        )}

        <section className="editor-grid">
          <Field label="Question no." error={errors.number} required>
            {(id) => (
              <input
                id={id}
                type="number"
                min="1"
                inputMode="numeric"
                value={draft.number}
                onChange={(e) => patch({ number: e.target.value })}
              />
            )}
          </Field>
          <div>
            <CategorySelect
              label="Subject"
              value={draft.subject}
              newValue={newSubject}
              options={library.subjects}
              emptyLabel="Unclassified"
              onChange={(value) => patch({ subject: value, topic: "" })}
              onNewChange={(v) => {
                setNewSubject(v);
                setDirty(true);
              }}
            />
            {errors.subject && <p className="field-error">{errors.subject}</p>}
          </div>
          <div>
            <CategorySelect
              label="Topic"
              value={draft.topic}
              newValue={newTopic}
              options={topicOptions}
              emptyLabel="No topic"
              disabled={!resolvedSubject}
              onChange={(value) => patch({ topic: value })}
              onNewChange={(v) => {
                setNewTopic(v);
                setDirty(true);
              }}
            />
            {errors.topic && <p className="field-error">{errors.topic}</p>}
          </div>
        </section>

        <section className="editor-section">
          <h3>Question</h3>
          <Field
            label="Question language"
            hint={
              draft.gu
                ? "Remove the Gujarati version below to change the language."
                : "Gujarati-only questions have no separate translation."
            }
          >
            {(id) => (
              <select
                id={id}
                value={draft.lang}
                disabled={Boolean(draft.gu)}
                onChange={(e) => patch({ lang: e.target.value })}
              >
                <option value="en">English</option>
                <option value="gu">ગુજરાતી (Gujarati)</option>
              </select>
            )}
          </Field>
          {question?.source?.hasQuestionSnapshot && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={draft.snapshot}
                onChange={(e) => patch({ snapshot: e.target.checked })}
              />
              <span>
                Show the original PDF snapshot instead of the text below
              </span>
            </label>
          )}
          <RichTextField
            ref={stemRef}
            kind="QUESTION"
            label="Question text"
            initialHtml={draft.stemHtml}
            invalid={Boolean(errors.stem)}
            placeholder="Type the question. Use x² / x₂ for powers and indices."
            onChange={(value) => {
              html.current.stem = value;
              patch({});
            }}
          />
          {errors.stem && <p className="field-error">{errors.stem}</p>}
          <ImageStrip
            paperId={paperId}
            slots={draft.stemImages}
            onAdd={addImages("stemImages", "q")}
            onRemove={removeImage("stemImages", stemRef)}
            onPlace={(index) => stemRef.current?.insertImage(index)}
            addLabel="Add figure"
          />
          <details
            className="disclosure"
            open={Boolean(draft.passageHtml || draft.passageImages.length)}
          >
            <summary>Passage / comprehension (optional)</summary>
            <RichTextField
              ref={passageRef}
              kind="PASSAGE"
              label="Passage"
              initialHtml={draft.passageHtml}
              placeholder="Shared passage that several questions refer to"
              onChange={(value) => {
                html.current.passage = value;
                patch({});
              }}
            />
            <ImageStrip
              paperId={paperId}
              slots={draft.passageImages}
              onAdd={addImages("passageImages", "passage")}
              onRemove={removeImage("passageImages", passageRef)}
              onPlace={(index) => passageRef.current?.insertImage(index)}
              addLabel="Add passage image"
            />
          </details>
        </section>

        <section className="editor-section">
          <h3>Options</h3>
          <p className="muted small">
            Select the radio button beside the correct option.
          </p>
          {errors.correct && <p className="field-error">{errors.correct}</p>}
          <div
            className="option-editors"
            role="radiogroup"
            aria-label="Correct option"
          >
            {LABELS.map((label, i) => (
              <div
                className={`option-editor ${draft.correct === i ? "is-correct" : ""}`}
                key={label}
              >
                <label className="option-pick">
                  <input
                    type="radio"
                    name="correct"
                    checked={draft.correct === i}
                    onChange={() => patch({ correct: i })}
                    aria-label={`Option ${label} is correct`}
                  />
                  <span className="opt-label">{label}</span>
                </label>
                <div className="option-fields">
                  <RichTextField
                    ref={(el) => (optionRefs.current[i] = el)}
                    compact
                    kind="OPTION"
                    label={`Option ${label}`}
                    initialHtml={draft.options[i].html}
                    invalid={Boolean(errors.options?.[i])}
                    placeholder={`Option ${label}`}
                    onChange={(value) => {
                      html.current.options[i] = value;
                      patch({});
                    }}
                  />
                  {errors.options?.[i] && (
                    <p className="field-error">{errors.options[i]}</p>
                  )}
                  <div className="option-image">
                    {draft.options[i].image ? (
                      <>
                        <SlotThumb
                          paperId={paperId}
                          item={draft.options[i].image}
                        />
                        <button
                          type="button"
                          className="link-btn danger"
                          onClick={() => clearOptionImage(i)}
                        >
                          <Trash2 size={13} /> Remove image
                        </button>
                      </>
                    ) : (
                      <label className="link-btn">
                        <ImageIcon size={14} /> Add image
                        <input
                          type="file"
                          hidden
                          accept={IMAGE_ACCEPT}
                          onChange={(e) => {
                            setOptionImage(i, Array.from(e.target.files || []));
                            e.target.value = "";
                          }}
                        />
                      </label>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {draft.lang !== "gu" && (
          <section className="editor-section">
            <h3>
              Gujarati version <span className="muted small">(optional)</span>
            </h3>
            {!draft.gu ? (
              <>
                <p className="muted small">
                  Add a Gujarati question and options to make this a bilingual
                  question. The correct option is shared.
                </p>
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={enableGu}
                >
                  <Plus size={15} /> Add Gujarati version
                </button>
              </>
            ) : (
              <>
                {question?.translations?.gu?.hasQuestionSnapshot && (
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={draft.gu.snapshot}
                      onChange={(e) => patchGu({ snapshot: e.target.checked })}
                    />
                    <span>
                      Show the original PDF snapshot instead of the Gujarati
                      text below
                    </span>
                  </label>
                )}
                <RichTextField
                  ref={guStemRef}
                  kind="QUESTION"
                  label="Gujarati question text"
                  initialHtml={draft.gu.stemHtml}
                  invalid={Boolean(errors.guStem)}
                  placeholder="ગુજરાતીમાં પ્રશ્ન લખો"
                  onChange={(value) => {
                    html.current.guStem = value;
                    patch({});
                  }}
                />
                {errors.guStem && (
                  <p className="field-error">{errors.guStem}</p>
                )}
                <ImageStrip
                  paperId={paperId}
                  slots={draft.gu.stemImages}
                  onAdd={addGuImages}
                  onRemove={removeGuImage}
                  onPlace={(index) => guStemRef.current?.insertImage(index)}
                  addLabel="Add figure"
                />
                <div className="option-editors">
                  {LABELS.map((label, i) => (
                    <div
                      className={`option-editor ${draft.correct === i ? "is-correct" : ""}`}
                      key={label}
                    >
                      <span className="option-pick">
                        <span className="opt-label">{label}</span>
                      </span>
                      <div className="option-fields">
                        <RichTextField
                          ref={(el) => (guOptionRefs.current[i] = el)}
                          compact
                          kind="OPTION"
                          label={`Gujarati option ${label}`}
                          initialHtml={draft.gu.options[i].html}
                          invalid={Boolean(errors.guOptions?.[i])}
                          placeholder={`વિકલ્પ ${label}`}
                          onChange={(value) => {
                            html.current.guOptions[i] = value;
                            patch({});
                          }}
                        />
                        {errors.guOptions?.[i] && (
                          <p className="field-error">{errors.guOptions[i]}</p>
                        )}
                        <div className="option-image">
                          {draft.gu.options[i].image ? (
                            <>
                              <SlotThumb
                                paperId={paperId}
                                item={draft.gu.options[i].image}
                              />
                              <button
                                type="button"
                                className="link-btn danger"
                                onClick={() => clearGuOptionImage(i)}
                              >
                                <Trash2 size={13} /> Remove image
                              </button>
                            </>
                          ) : (
                            <label className="link-btn">
                              <ImageIcon size={14} /> Add image
                              <input
                                type="file"
                                hidden
                                accept={IMAGE_ACCEPT}
                                onChange={(e) => {
                                  setGuOptionImage(
                                    i,
                                    Array.from(e.target.files || []),
                                  );
                                  e.target.value = "";
                                }}
                              />
                            </label>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn-quiet danger"
                  onClick={removeGu}
                >
                  <Trash2 size={14} /> Remove Gujarati version
                </button>
              </>
            )}
          </section>
        )}

        <section className="editor-section">
          <NotesPreview value={draft.notes} />
          <Field
            label="Explanation / note"
            hint="Shown in exam review and in the question bank."
          >
            {(id) => (
              <textarea
                id={id}
                rows={3}
                value={draft.notes}
                onChange={(e) => patch({ notes: e.target.value })}
                placeholder="Why the answer is correct, a shortcut, or a reminder…"
              />
            )}
          </Field>
        </section>
      </div>
    </Modal>
  );
}
