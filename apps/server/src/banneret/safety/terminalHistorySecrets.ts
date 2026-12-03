import * as Effect from "effect/Effect";
import type { BoundedTerminalHistory } from "../../terminal/Manager.ts";
import { LocalSecretPolicy, REDACTED, redactSecretText } from "./localSecretPolicy.ts";

type HistoryCursor = ReturnType<BoundedTerminalHistory["persistenceUpdate"]>["cursor"];

export const makeTerminalHistoryPrivacy = Effect.gen(function* () {
  const secrets = yield* LocalSecretPolicy;
  const persisted = new WeakMap<BoundedTerminalHistory, HistoryCursor>();
  const redact = (history: string) => redactSecretText(history, secrets.scanners()) ?? REDACTED;

  const prepare = (history: BoundedTerminalHistory, immediate: boolean) => {
    // A token can span several PTY writes, so scan the complete bounded history.
    const raw = history.value();
    const safe = redact(raw);
    const update = history.persistenceUpdate(
      immediate || safe !== raw ? undefined : persisted.get(history),
    );
    return {
      append: update.append,
      data: update.append ? update.data : safe,
      commit: () => {
        if (safe === raw) persisted.set(history, update.cursor);
      },
    };
  };

  return {
    prepare,
    redact,
    delete: (history: BoundedTerminalHistory) => persisted.delete(history),
  };
});
