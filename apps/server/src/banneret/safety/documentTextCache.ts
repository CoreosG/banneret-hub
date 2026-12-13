// oxlint-disable effecttsgo/node-builtin-import -- the sidecar is replaced within its own directory.
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as EffectFileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { LocalSecretPolicy, redactSecretText } from "./localSecretPolicy.ts";
import { retryLockedRename } from "../retryLockedRename.ts";

const removeOrphanedSidecar = Effect.fnUntraced(function* (
  fs: EffectFileSystem.FileSystem,
  source: string,
  sidecar: string,
) {
  if (yield* fs.exists(source)) return sidecar;
  yield* fs.remove(sidecar, { force: true });
});

class AttachmentTextPolicyUnavailable extends Schema.TaggedError<AttachmentTextPolicyUnavailable>()(
  "AttachmentTextPolicyUnavailable",
  {},
) {}

const makeSidecarAccess = Effect.fnUntraced(function* (fs: EffectFileSystem.FileSystem) {
  const policy = yield* LocalSecretPolicy;
  const redact = (content: string) => redactSecretText(content, policy.scanners());
  const redactForWrite = Effect.fnUntraced(function* (content: string) {
    const safe = redact(content);
    if (safe === undefined) return yield* new AttachmentTextPolicyUnavailable();
    return safe;
  });
  const has = Effect.fnUntraced(
    function* (sidecar: string) {
      const content = yield* fs.readFileString(sidecar);
      const scanners = policy.scanners();
      if (!scanners) return false;
      const safe = redactSecretText(content, scanners);
      if (safe === undefined) {
        yield* fs.remove(sidecar, { force: true });
        return false;
      }
      if (safe !== content) {
        yield* Effect.gen(function* () {
          const pending = yield* fs.makeTempFileScoped({ directory: NodePath.dirname(sidecar) });
          yield* fs.writeFileString(pending, safe);
          yield* retryLockedRename(fs.rename(pending, sidecar));
        }).pipe(Effect.scoped, Effect.uninterruptible);
      }
      return (
        (yield* removeOrphanedSidecar(fs, sidecar.slice(0, -".txt".length), sidecar)) !== undefined
      );
    },
    Effect.orElseSucceed(() => false),
  );
  return { has, redactForWrite };
});

// Restricted to extracted document sidecars and the source file's size check.
export const FileSystem = Effect.gen(function* () {
  const fs = yield* EffectFileSystem.FileSystem;
  const { has, redactForWrite } = yield* makeSidecarAccess(fs);
  return {
    exists: has,
    stat: fs.stat,
    writeFileString: fs.writeFileString,
    redactForWrite,
    rename: (from: string, to: string) => retryLockedRename(fs.rename(from, to)),
    remove: fs.remove,
    removeOrphan: (source: string, sidecar: string) => removeOrphanedSidecar(fs, source, sidecar),
  };
});
