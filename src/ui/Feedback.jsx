import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Modal from "./Modal.jsx";
import { AlertTriangle, CheckCircle2, Info, X } from "./icons.js";

/* ---------------------------------- Toasts --------------------------------- */

const ToastContext = createContext(null);
const ConfirmContext = createContext(null);

export function useToast() {
  return useContext(ToastContext);
}
export function useConfirm() {
  return useContext(ConfirmContext);
}

let toastSeq = 0;

export function FeedbackProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const [dialog, setDialog] = useState(null);
  const timers = useRef(new Map());

  const dismiss = useCallback((id) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (kind, message, options = {}) => {
      const id = ++toastSeq;
      const duration = options.duration ?? (kind === "error" ? 8000 : 4200);
      setToasts((list) => [...list.slice(-3), { id, kind, message, action: options.action }]);
      if (duration > 0) timers.current.set(id, window.setTimeout(() => dismiss(id), duration));
      return id;
    },
    [dismiss],
  );

  const toast = useMemo(
    () => ({
      success: (m, o) => push("success", m, o),
      error: (m, o) => push("error", m, o),
      info: (m, o) => push("info", m, o),
      dismiss,
    }),
    [push, dismiss],
  );

  const confirm = useCallback(
    (options) =>
      new Promise((resolve) => {
        setDialog({ ...options, resolve });
      }),
    [],
  );

  useEffect(() => {
    const map = timers.current;
    return () => map.forEach((t) => window.clearTimeout(t));
  }, []);

  const settle = (value) => {
    dialog?.resolve(value);
    setDialog(null);
  };

  return (
    <ToastContext.Provider value={toast}>
      <ConfirmContext.Provider value={confirm}>
        {children}
        <div className="toast-region" aria-live="polite" aria-atomic="false">
          {toasts.map((t) => (
            <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
              {t.kind === "success" ? <CheckCircle2 size={18} /> : t.kind === "error" ? <AlertTriangle size={18} /> : <Info size={18} />}
              <span className="toast-msg">{t.message}</span>
              {t.action && (
                <button
                  type="button"
                  className="toast-action"
                  onClick={() => {
                    t.action.onClick();
                    dismiss(t.id);
                  }}
                >
                  {t.action.label}
                </button>
              )}
              <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
                <X size={15} />
              </button>
            </div>
          ))}
        </div>
        {dialog && <ConfirmModal dialog={dialog} onSettle={settle} />}
      </ConfirmContext.Provider>
    </ToastContext.Provider>
  );
}

function ConfirmModal({ dialog, onSettle }) {
  const [checked, setChecked] = useState(Boolean(dialog.checkbox?.defaultChecked));
  return (
    <Modal
      size="sm"
      title={dialog.title}
      onClose={() => onSettle(false)}
      footer={
        <>
          <button type="button" className="btn" onClick={() => onSettle(false)}>
            {dialog.cancelLabel || "Cancel"}
          </button>
          <button
            type="button"
            className={`btn ${dialog.tone === "danger" ? "btn-danger" : "btn-primary"}`}
            data-autofocus
            onClick={() => onSettle(dialog.checkbox ? { checked } : true)}
          >
            {dialog.confirmLabel || "Confirm"}
          </button>
        </>
      }
    >
      {dialog.message && <p className="confirm-message">{dialog.message}</p>}
      {dialog.checkbox && (
        <label className="check-row">
          <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
          <span>{dialog.checkbox.label}</span>
        </label>
      )}
    </Modal>
  );
}
