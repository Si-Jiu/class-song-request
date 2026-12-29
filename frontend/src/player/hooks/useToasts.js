import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Toast queue with auto-dismiss timers and cleanup on unmount.
 */
export function useToasts() {
  const [toasts, setToasts] = useState([]);
  const toastSeqRef = useRef(0);
  const toastTimersRef = useRef(new Map());

  const dismissToast = useCallback((id) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback((message) => {
    if (!message) return;
    const id = ++toastSeqRef.current;
    setToasts((prev) => [...prev.slice(-2), { id, message }]);
    const timer = setTimeout(() => {
      toastTimersRef.current.delete(id);
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3400);
    toastTimersRef.current.set(id, timer);
  }, []);

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  return { toasts, showToast, dismissToast };
}
