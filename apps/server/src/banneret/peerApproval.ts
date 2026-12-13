// oxlint-disable effecttsgo/node-builtin-import -- Sign single-use approvals issued by this Hub.
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import { OrchestratorMcpFailure, type EnvironmentId } from "@t3tools/contracts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import {
  McpInvocationContext,
  linkedCallersOnly,
  type McpClientCaller,
} from "../mcp/McpInvocationContext.ts";
import {
  dispatchKind,
  knownDispatch,
  payloadHash,
  sensitiveApprovalRequired,
} from "./sensitiveActions.ts";
import { policyTargetOf } from "./workspacePolicy.ts";
import { requestSensitiveDispatch } from "./sensitiveCards.ts";

// Only the receiving dispatch guard sends this error, before invoking the requested tool.
export const peerApprovalNeeded = "The linked environment requires write preparation.";
export const peerApprovalHeader = "t3-write-approval";
export const peerPrepareTool = "banneret_peer_prepare_write";
export const PeerApprovalPhase = Context.Reference<string | undefined>(
  "banneret/PeerApprovalPhase",
  {
    defaultValue: () => undefined,
  },
);

const lifetimeMs = 60_000;
const maxOutstanding = 1024;
const key = NodeCrypto.randomBytes(32);
const outstanding = new Map<string, number>();
const proofFormat = /^([a-f0-9]{32})\.([A-Za-z0-9_-]{43})$/;

const sign = (nonce: string, expiresAt: number, binding: unknown) =>
  NodeCrypto.createHmac("sha256", key).update(payloadHash({ nonce, expiresAt, binding })).digest();
const refusal = () => new McpSchema.InvalidParams({ message: sensitiveApprovalRequired });

const bindingOf = (
  here: EnvironmentId,
  client: McpClientCaller,
  tool: string,
  args: Readonly<Record<string, unknown>>,
) => ({
  here,
  link: client.sessionId,
  limits: client.narrowedTo,
  sender: client.senderThread,
  tool,
  arguments: args,
});

const Prepare = Schema.Struct({
  tool: Schema.String,
  arguments: Schema.Record(Schema.String, Schema.Unknown),
});
export const PeerWriteProof = Schema.Struct({ proof: Schema.String });
const PrepareTool = Tool.make(peerPrepareTool, {
  description: "Request a one-use approval for a linked write.",
  parameters: Prepare,
  success: PeerWriteProof,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext, ThreadManagementService],
}).annotate(McpSchema.EnabledWhen, linkedCallersOnly);

export const peerApprovalToolkit = Toolkit.make(PrepareTool);
const denied = () =>
  new OrchestratorMcpFailure({ code: "capability_denied", message: sensitiveApprovalRequired });

/** An older peer refuses this dedicated tool before performing a write. */
const preparePeerWrite = Effect.fn("PeerWriteApproval.prepare")(function* ({
  tool,
  arguments: args,
}: typeof Prepare.Type) {
  const { environmentId, client } = yield* McpInvocationContext;
  if (
    !client?.linked ||
    client.access === "read-only" ||
    tool === peerPrepareTool ||
    !knownDispatch("mcp", tool) ||
    dispatchKind("peer", tool, args) !== "sensitive"
  )
    return yield* denied();
  const approved = yield* requestSensitiveDispatch(environmentId, {
    surface: "peer",
    name: tool,
    title: `Incoming link · ${tool}`,
    policyTarget: { ...policyTargetOf(args), sessionId: client.sessionId },
    target: { linkSession: client.sessionId, arguments: args, limits: client.narrowedTo },
  }).pipe(
    Effect.mapError(
      (error) => new OrchestratorMcpFailure({ code: "capability_denied", message: error.message }),
    ),
  );
  if (!approved) return yield* denied();
  return yield* issuePeerWriteProof(bindingOf(environmentId, client, tool, args));
});

export const issuePeerWriteProof = Effect.fnUntraced(function* (binding: unknown) {
  const now = yield* Clock.currentTimeMillis;
  for (const [nonce, expiration] of outstanding) {
    if (expiration <= now) outstanding.delete(nonce);
  }
  if (outstanding.size >= maxOutstanding) return yield* denied();
  const nonce = NodeCrypto.randomBytes(16).toString("hex");
  const expiresAt = now + lifetimeMs;
  outstanding.set(nonce, expiresAt);
  return {
    proof: `${nonce}.${sign(nonce, expiresAt, binding).toString("base64url")}`,
  };
});

export const peerApprovalHandlers = McpToolAccess.toLayer(peerApprovalToolkit, {
  [peerPrepareTool]: McpToolAccess.writes(preparePeerWrite, { linkedCallers: "allowed" }),
});

/** A write can redeem its proof once on the same authenticated link with the same input. */
export const admitPeerWrite = Effect.fnUntraced(function* (
  here: EnvironmentId,
  client: McpClientCaller,
  tool: string,
  args: Readonly<Record<string, unknown>>,
  header: string | undefined,
) {
  if (client.access === "read-only") return yield* refusal();
  return yield* consumePeerWriteProof(bindingOf(here, client, tool, args), header);
});

export const consumePeerWriteProof = Effect.fnUntraced(function* (
  binding: unknown,
  header: string | undefined,
) {
  if (!header) return yield* refusal();
  const match = proofFormat.exec(header);
  if (!match) return yield* refusal();
  const nonce = match[1]!;
  const encoded = match[2]!;
  const now = yield* Clock.currentTimeMillis;
  const expiresAt = outstanding.get(nonce);
  if (expiresAt === undefined || expiresAt <= now) return yield* refusal();
  const actual = Buffer.from(encoded, "base64url");
  const expected = sign(nonce, expiresAt, binding);
  if (actual.length !== expected.length || !NodeCrypto.timingSafeEqual(actual, expected))
    return yield* refusal();
  outstanding.delete(nonce);
});
