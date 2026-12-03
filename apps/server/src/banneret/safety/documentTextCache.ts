import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import { LocalSecretPolicy, redactSecretText } from "./localSecretPolicy.ts";

export const makeRedactor = Effect.gen(function* () {
  const secrets = yield* LocalSecretPolicy;
  return (content: string) => redactSecretText(content, secrets.scanners());
});

export const removeOrphanedSidecar = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  source: string,
  sidecar: string,
) {
  if (yield* fs.exists(source)) return sidecar;
  yield* fs.remove(sidecar, { force: true });
});
