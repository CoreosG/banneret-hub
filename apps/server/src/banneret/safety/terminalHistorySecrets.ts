import { retainedTerminalHistory } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { BoundedTerminalHistory } from "../../terminal/Manager.ts";
import { LocalSecretPolicy, REDACTED, redactSecretText } from "./localSecretPolicy.ts";

type HistoryCursor = ReturnType<BoundedTerminalHistory["persistenceUpdate"]>["cursor"];

export const makeTerminalHistoryPrivacy = Effect.fnUntraced(function* (fileByteLimit: number) {
  const fs = yield* FileSystem.FileSystem;
  const secrets = yield* LocalSecretPolicy;
  const persisted = new WeakMap<BoundedTerminalHistory, HistoryCursor>();
  const redact = (history: string) => redactSecretText(history, secrets.scanners()) ?? REDACTED;
  const readOverlap = Effect.fn("terminal.readHistoryOverlap")(
    function* (path: string, fileBytes: number) {
      const file = yield* fs.open(path, { flag: "r" });
      if ((yield* file.stat).size !== BigInt(fileBytes)) return;
      const bytes = new Uint8Array(fileBytes);
      for (let offset = 0; offset < fileBytes;) {
        const read = yield* file.read(bytes.subarray(offset));
        if (read === 0) return;
        offset += read;
      }
      return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    },
    Effect.scoped,
    Effect.orElseSucceed(() => undefined),
  );

  const prepare = Effect.fnUntraced(function* (
    { history, immediate }: { history: BoundedTerminalHistory; immediate: boolean },
    path: string,
  ) {
    const raw = history.value();
    const safe = redact(raw);
    const previous = persisted.get(history);
    const update = history.persistenceUpdate(immediate || safe !== raw ? undefined : previous);
    const snapshot = (masked: string, trackCursor: boolean) => {
      const data = retainedTerminalHistory(masked, fileByteLimit);
      return {
        append: false,
        data,
        cursor:
          trackCursor && data === raw
            ? { ...update.cursor, fileBytes: Buffer.byteLength(data) }
            : undefined,
      };
    };

    if (!update.append || !previous) return snapshot(safe, safe === raw);
    if (update.data.length > 0) {
      // Policies may use unbounded expressions. The whole bounded file is the overlap.
      const overlap = yield* readOverlap(path, previous.fileBytes);
      if (overlap === undefined) return snapshot(safe, true);
      const combined = overlap + Buffer.from(update.data).toString();
      const masked = redact(combined);
      if (masked !== combined) return snapshot(masked, false);
    }
    return {
      append: true,
      data: update.data,
      cursor: update.cursor,
    };
  });

  return {
    prepare,
    redact,
    delete: (history: BoundedTerminalHistory) => persisted.delete(history),
    set: (history: BoundedTerminalHistory, cursor: HistoryCursor | undefined) => {
      if (cursor) persisted.set(history, cursor);
    },
  };
});
