import { useEffect, useRef } from "react";
import { useStableCallback } from "../hooks/useStableCallback";

export function useHeldProviderSend(loading: boolean, draftKey: string, prompt: string) {
  const request = useRef<{ draftKey: string; prompt: string; submit: () => void } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- replay the user's submit when the environment publishes its provider catalog
  useEffect(() => {
    const queued = request.current;
    if (queued === null) return;
    if (queued.draftKey !== draftKey || queued.prompt !== prompt) {
      request.current = null;
    } else if (!loading) {
      request.current = null;
      queued.submit();
    }
  }, [loading, draftKey, prompt]);

  return useStableCallback((submit: () => void) => {
    if (request.current === null) request.current = { draftKey, prompt, submit };
  });
}
