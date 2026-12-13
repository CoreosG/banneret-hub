// oxlint-disable effecttsgo/node-builtin-import -- outside chat keeps its binding and empty cwd in the Hub state directory.
import { outsideChatProof } from "./OutsideProof.ts";
export { outsideChatEnabled } from "./OutsideProof.ts";
export { setupProposalPolicy } from "../setupSync/proposalPolicy.ts";
import { ProviderAdapterV2RuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import { ServerConfig } from "../../config.ts";
import { RuntimePolicyResolveError } from "../../orchestration-v2/RuntimePolicy.ts";
import type { ModelSelection, OrchestrationV2AppThread } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { BanneretRelayError, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const Binding = Schema.Struct({
  relayOrigin: Schema.String,
  bookingId: Schema.String,
  host: Schema.String,
  sandboxMachineId: Schema.String,
  machine: Schema.String,
});
export type OutsideBinding = typeof Binding.Type;

export const outsideThreadPrefix = "outside-sandbox-";
export const isOutsideThread = (id: string) => id.startsWith(outsideThreadPrefix);
export const outsideUnavailable = () =>
  new BanneretRelayError({
    code: "outside_connection_unavailable",
    message: "The outside sandbox connection is unavailable.",
  });

const local = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: outsideUnavailable });

function folder(stateDir: string, id: ThreadId) {
  if (!/^outside-sandbox-[0-9a-f-]{36}$/.test(id)) throw new Error("Invalid outside thread ID");
  return NodePath.join(stateDir, "banneret", "outside-chat", id);
}

export const outsideCwd = (stateDir: string, id: ThreadId) =>
  NodePath.join(folder(stateDir, id), "work");

export const readOutsideBinding = (stateDir: string, id: ThreadId) =>
  local(async () =>
    JSON.parse(await NodeFSP.readFile(NodePath.join(folder(stateDir, id), "binding.json"), "utf8")),
  ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Binding)), Effect.mapError(outsideUnavailable));

const emptyOutsideCwd = (stateDir: string, id: ThreadId) =>
  local(async () => {
    const cwd = outsideCwd(stateDir, id);
    if ((await NodeFSP.lstat(cwd)).isSymbolicLink() || (await NodeFSP.readdir(cwd)).length !== 0)
      throw new Error("The outside workspace must be empty");
    return cwd;
  });

export const writeOutsideBinding = (stateDir: string, id: ThreadId, binding: OutsideBinding) =>
  local(async () => {
    const dir = folder(stateDir, id);
    await NodeFSP.mkdir(NodePath.dirname(dir), { recursive: true, mode: 0o700 });
    await NodeFSP.mkdir(dir, { mode: 0o700 });
    await NodeFSP.mkdir(outsideCwd(stateDir, id), { mode: 0o700 });
    await NodeFSP.writeFile(NodePath.join(dir, "binding.json"), JSON.stringify(binding), {
      flag: "wx",
      mode: 0o600,
    });
  });

export const OUTSIDE_READ_TOOL = "banneret_sandbox_read_files";
export const OUTSIDE_WRITE_TOOL = "banneret_sandbox_change_files";
const OUTSIDE_MCP_TOOLS: readonly string[] = [
  OUTSIDE_READ_TOOL,
  OUTSIDE_WRITE_TOOL,
  "banneret_lease_take",
  "banneret_lease_check",
  "banneret_lease_release",
];
export const outsideToolAllowed = (name: string) => OUTSIDE_MCP_TOOLS.includes(name);

export const OUTSIDE_SANDBOX_POLICY = "banneret-outside-sandbox";
export const outsidePolicy = Effect.gen(function* () {
  const config = yield* Effect.serviceOption(ServerConfig);
  return Effect.fn("SandboxOutsideChat.runtime")(function* (
    input: { thread: OrchestrationV2AppThread; modelSelection: ModelSelection },
    driver: string | undefined,
  ) {
    const { thread, modelSelection } = input;
    const refusal = (cause: unknown) =>
      new RuntimePolicyResolveError({
        providerInstanceId: modelSelection.instanceId,
        projectId: thread.projectId,
        cause,
      });
    const proof = yield* outsideChatProof();
    if (driver !== "claudeAgent" || Option.isNone(config) || !proof)
      return yield* refusal("Outside sandbox chat requires Claude and a verified host setup.");
    const { stateDir } = config.value;
    const binding = yield* readOutsideBinding(stateDir, thread.id).pipe(Effect.mapError(refusal));
    if (binding.relayOrigin !== proof.relayOrigin || binding.host !== proof.host)
      return yield* refusal("The attended proof is for a different pool host.");
    const cwd = yield* emptyOutsideCwd(stateDir, thread.id).pipe(Effect.mapError(refusal));
    return ProviderAdapterV2RuntimePolicy.make({
      cwd,
      runtimeMode: "approval-required",
      interactionMode: thread.interactionMode,
      sandboxPolicy: OUTSIDE_SANDBOX_POLICY,
    });
  });
});
