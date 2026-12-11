// Banneret Hub: a clock for the Orchestrator's "12 min ago" lines.
import { useEffect, useState } from "react";

/** The current time, moved on once a minute. */
export function useNow() {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a clock for relative times
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
