import { useCallback, useEffect, useRef, useState } from 'react';

export interface ToastAction {
  label: string;
  onClick: () => void;
}
export interface ToastData {
  id: number;
  message: string;
  tone?: 'default' | 'error';
  actions?: ToastAction[];
}

export function useToast() {
  const [toast, setToast] = useState<ToastData | null>(null);
  const seq = useRef(0);
  const show = useCallback((message: string, opts: Omit<ToastData, 'id' | 'message'> = {}) => {
    setToast({ id: ++seq.current, message, ...opts });
  }, []);
  const dismiss = useCallback(() => setToast(null), []);
  return { toast, show, dismiss };
}

export function Toast({ toast, onDismiss }: { toast: ToastData | null; onDismiss: () => void }) {
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(onDismiss, toast.actions?.length ? 7000 : 4000);
    return () => clearTimeout(t);
  }, [toast, onDismiss]);
  return (
    <div className="toast-region" aria-live="polite" aria-atomic="true">
      {toast && (
        <div key={toast.id} className={`toast ${toast.tone === 'error' ? 'toast-error' : ''}`} role="status">
          <span className="toast-msg">{toast.message}</span>
          {toast.actions?.map((a) => (
            <button
              key={a.label}
              type="button"
              className="toast-btn"
              onClick={() => {
                onDismiss();
                a.onClick();
              }}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
