import { CommandId, MessageId, ThreadId, SandboxReceipt } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { workspacesFilePath } from "../Workspaces.ts";
import { readSandboxPolicy } from "../lease/SandboxAdmission.ts";
import { BanneretEnrolment, relayHash } from "../relay/Enrolment.ts";
import { type SandboxHandoff, sandboxHandoffOf } from "../relay/WorkflowDocument.ts";
import { BanneretAgentRelays } from "./AgentRelays.ts";
import { isOutsideThread, outsideChatEnabled } from "../sandbox/OutsideThread.ts";
import { retryLockedRename } from "../retryLockedRename.ts";

const Watch = Schema.Struct({
  relayOrigin: Schema.String,
  login: Schema.String,
  threadId: ThreadId,
  taskId: Schema.String,
  id: Schema.String,
  delivered: Schema.String,
});
const fileSchema = Schema.fromJsonString(Watch);
const encodeReceipt = Schema.encodeEffect(Schema.fromJsonString(SandboxReceipt));
const encodeWatch = Schema.encodeEffect(fileSchema);
const decodeWatch = Schema.decodeEffect(fileSchema);
const dir = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(path.dirname(yield* workspacesFilePath), "sandbox-handoffs");
});
const write = Effect.fn("SandboxHandoff.write")(function* (watch: typeof Watch.Type) {
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* dir;
  yield* fs.makeDirectory(folder, { recursive: true });
  const file = (yield* Path.Path).join(
    folder,
    relayHash(watch.relayOrigin + "/" + watch.id) + ".json",
  );
  yield* fs.writeFileString(file + ".new", yield* encodeWatch(watch), {
    mode: 0o600,
  });
  yield* retryLockedRename(fs.rename(file + ".new", file));
});

export const follow = (watch: Omit<typeof Watch.Type, "delivered">) =>
  isOutsideThread(watch.threadId) ? Effect.void : write({ ...watch, delivered: "waiting" });

export const hasHandoff = Effect.fn("SandboxHandoff.hasHandoff")(function* (
  relayOrigin: string,
  login: string,
  taskId: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* dir;
  if (!(yield* fs.exists(folder))) return false;
  for (const name of yield* fs.readDirectory(folder)) {
    if (!name.endsWith(".json")) continue;
    const watch = yield* fs.readFileString(path.join(folder, name)).pipe(
      Effect.flatMap(decodeWatch),
      Effect.catchIf(
        (error) => error._tag === "PlatformError" && error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
    );
    if (watch?.relayOrigin === relayOrigin && watch.login === login && watch.taskId === taskId)
      return true;
  }
  return false;
});

/**
 * The state change to tell the requesting thread about. The Hub sends the receipt; `text` is the company's
 * sentence for that step, if it has one.
 */
export const bookingNotice = (
  receipt: typeof SandboxReceipt.Type,
  now: number,
  outsideLive: boolean,
  { expiryNoticeSeconds, procedure }: SandboxHandoff,
) => {
  const outside = receipt.control === "outside";
  switch (receipt.state) {
    case "starting":
      return { key: "starting", text: outside ? procedure.startingOutside : procedure.starting };
    case "running":
      if (
        expiryNoticeSeconds > 0 &&
        receipt.endsAt &&
        Date.parse(receipt.endsAt) - now <= expiryNoticeSeconds * 1000
      )
        return { key: "expiring-" + receipt.endsAt, text: procedure.expiring };
      return {
        key: "running",
        text: !outside
          ? procedure.running
          : outsideLive
            ? procedure.runningOutsideLive
            : procedure.runningOutside,
      };
    case "ending":
    case "ended":
    case "cleanup_failed":
      return { key: "closed", text: procedure.closed };
    default:
      return null;
  }
};

// A sandbox cannot complete its hand-off after its own Hub disappears. Wake the requesting thread on its original Hub.
export const refreshHandoffs = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* dir;
  const relays = yield* BanneretAgentRelays;
  const enrolment = yield* BanneretEnrolment;
  const threads = yield* ThreadManagementService;
  const refresh = Effect.fn("SandboxHandoff.refresh")(function* (file: string) {
    const watch = yield* fs.readFileString(file).pipe(Effect.flatMap(decodeWatch));
    if (isOutsideThread(watch.threadId)) {
      yield* fs.remove(file);
      return;
    }
    const caller = yield* relays.forThread(watch.threadId);
    if (caller?.relayOrigin !== watch.relayOrigin || caller.me.login !== watch.login) return;
    const relay = yield* enrolment.relay(watch.relayOrigin);
    if (!relay) return;
    const receipt = yield* relay.sandbox({ kind: "read", id: watch.id });
    if (receipt.taskId !== watch.taskId) return;
    const { workflow } = yield* readSandboxPolicy(relay);
    const notice = bookingNotice(
      receipt,
      DateTime.toEpochMillis(yield* DateTime.now),
      yield* outsideChatEnabled(),
      sandboxHandoffOf(workflow),
    );
    if (!notice || watch.delivered === notice.key) return;
    const key = "sandbox-" + relayHash([watch.relayOrigin, watch.id, notice.key].join("/"));
    yield* threads.sendToThread({
      threadId: watch.threadId,
      projectId: caller.projectId,
      commandId: CommandId.make(key),
      messageId: MessageId.make(key),
      text: [yield* encodeReceipt(receipt), notice.text].filter(Boolean).join("\n"),
      attachments: [],
      mode: "queue",
      createdBy: "agent",
      creationSource: "mcp",
    });
    if (notice.key === "closed") yield* fs.remove(file);
    else yield* write({ ...watch, delivered: notice.key });
  });

  if (!(yield* fs.exists(folder))) return;
  for (const name of yield* fs.readDirectory(folder)) {
    if (!name.endsWith(".json")) continue;
    yield* refresh(path.join(folder, name)).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Sandbox hand-off refresh failed", cause)),
    );
  }
});
export const lifecycle = Layer.effectDiscard(
  refreshHandoffs.pipe(
    Effect.catchCause((cause) => Effect.logWarning("Sandbox hand-offs unavailable", cause)),
    Effect.andThen(Effect.sleep("10 seconds")),
    Effect.forever,
    Effect.forkScoped,
  ),
);
