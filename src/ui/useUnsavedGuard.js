import { useCallback, useEffect, useRef } from "react";
import { useConfirm } from "./Feedback.jsx";
import { registerNavigationGuard } from "../state/router.js";

const DEFAULTS = {
  title: "Discard changes?",
  message: "You have unsaved changes.",
  confirmLabel: "Discard",
  cancelLabel: "Keep editing",
  tone: "danger",
};

/**
 * Protects work in an open dialog.
 *
 *   const confirmClose = useUnsavedGuard(dirty, { message: "…" });
 *   const requestClose = async () => { if (await confirmClose()) onClose(); };
 *
 * Use `requestClose` for the X button, Cancel, Esc and the click-outside handler. While `dirty` it also
 * asks before the tab is closed or reloaded, and before browser Back/Forward leaves the page.
 * `message` may be a function so it can describe the state at the moment the question is asked.
 */
export default function useUnsavedGuard(dirty, options = {}) {
  const confirm = useConfirm();
  const dirtyRef = useRef(dirty);
  const optionsRef = useRef(options);
  const pending = useRef(null);

  useEffect(() => {
    dirtyRef.current = dirty;
    optionsRef.current = options;
  });

  // One question at a time, however many times Esc / the backdrop are hit.
  const ask = useCallback(() => {
    if (!pending.current) {
      const merged = { ...DEFAULTS, ...optionsRef.current };
      if (typeof merged.message === "function") merged.message = merged.message();
      pending.current = Promise.resolve(confirm(merged))
        .then((ok) => Boolean(ok))
        .finally(() => {
          pending.current = null;
        });
    }
    return pending.current;
  }, [confirm]);

  useEffect(() => {
    if (!dirty) return undefined;
    const onBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    const unregister = registerNavigationGuard(() => (dirtyRef.current ? ask() : null));
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      unregister();
    };
  }, [dirty, ask]);

  return useCallback(() => (dirtyRef.current ? ask() : Promise.resolve(true)), [ask]);
}
