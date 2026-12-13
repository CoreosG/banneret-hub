// A peer link authenticates an environment. A separate credential binds an individual sender to
// that link. The operator provisions it through the two servers' startup configuration.
// oxlint-disable effecttsgo/node-builtin-import -- read protected startup configuration and compare credentials in constant time.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import type {
  OrchestrationV2LinkedSender,
  EnvironmentId,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { McpClientCaller } from "../mcp/McpInvocationContext.ts";

const proofHeader = "x-api-key"; // Already treated as a credential by HTTP tracing.
const credentialFormat = /^[A-Za-z0-9_-]{43}$/;
const Keys = Schema.Struct({
  incoming: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      threadId: Schema.String,
      digest: Schema.String,
    }),
  ),
  outgoing: Schema.Array(
    Schema.Struct({
      environmentId: Schema.String,
      threadId: Schema.String,
      credential: Schema.String,
    }),
  ),
});
const decodeKeys = Schema.decodeUnknownOption(Schema.fromJsonString(Keys));

function loadKeys(): typeof Keys.Type {
  try {
    const file = process.env.BANNERET_PEER_SENDER_KEYS_FILE;
    if (file)
      return Option.getOrElse(decodeKeys(NodeFS.readFileSync(file, "utf8")), () => ({
        incoming: [],
        outgoing: [],
      }));
  } catch {
    // A missing or unreadable protected configuration provides no thread authority.
  }
  return { incoming: [], outgoing: [] };
}

let configured: typeof Keys.Type | undefined;
const keys = () => (configured ??= loadKeys());
export const PeerSenderKeys = Context.Reference<typeof Keys.Type>("banneret/PeerSenderKeys", {
  defaultValue: keys,
});

function matches(bindings: typeof Keys.Type, sessionId: string, threadId: string, proof: string) {
  const binding = bindings.incoming.find(
    (key) => key.sessionId === sessionId && key.threadId === threadId,
  );
  if (!binding || !credentialFormat.test(binding.digest) || !credentialFormat.test(proof))
    return false;
  const actual = NodeCrypto.createHash("sha256").update(proof).digest();
  const expected = Buffer.from(binding.digest, "base64url");
  return expected.length === actual.length && NodeCrypto.timingSafeEqual(expected, actual);
}

export const verifiedPeerSender = Effect.fnUntraced(function* (link: McpClientCaller | undefined) {
  const sender = link?.senderThread;
  if (!link?.linked || !sender) return undefined;
  const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
  const proof = Option.getOrUndefined(request)?.headers[proofHeader];
  return proof && matches(yield* PeerSenderKeys, link.sessionId, sender.threadId, proof)
    ? sender
    : undefined;
});

/** Bound to one linked organization call and checked after each MCP handshake. */
export const PeerToolSendGuard = Context.Reference<Effect.Effect<void, OrchestratorMcpFailure>>(
  "banneret/PeerToolSendGuard",
  { defaultValue: () => Effect.void },
);

export const peerSenderCredential = (
  environmentId: EnvironmentId,
  sender: OrchestrationV2LinkedSender,
) => {
  const binding = keys().outgoing.find(
    (key) => key.environmentId === environmentId && key.threadId === sender.threadId,
  );
  return binding && credentialFormat.test(binding.credential)
    ? { [proofHeader]: binding.credential }
    : {};
};
