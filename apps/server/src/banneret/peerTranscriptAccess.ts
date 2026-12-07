import {
  OrchestrationV2LinkedSender,
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
  PEER_LINK_THREAD_STREAM_ROUTE,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpBody, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth, type McpClientSession } from "../auth/EnvironmentAuth.ts";
import { SENDER_THREAD_HEADER, type McpClientCaller } from "../mcp/McpInvocationContext.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { makePeerReach } from "./crossWorkspacePeers.ts";
import { isRecipeSetupThread, setupRequestUrl } from "./chat/recipeSetupPrivacy.ts";
import { verifiedPeerSender } from "./peerSenderIdentity.ts";
import { unassignedScratchIds } from "./ScratchOwnership.ts";

const routes = new Set([
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
  PEER_LINK_THREAD_STREAM_ROUTE,
]);
const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: { "cache-control": "no-store" } });
const missing = refusal(404, "thread_not_found");
const decodeSender = Schema.decodeUnknownOption(OrchestrationV2LinkedSender);

function claimedSender(header: string | undefined) {
  try {
    const parts = header?.split("/");
    if (parts?.length !== 3) return undefined;
    const [environmentId, threadId, title] = parts.map(decodeURIComponent);
    return Option.getOrUndefined(decodeSender({ environmentId, threadId, title }));
  } catch {
    return undefined;
  }
}

function transcriptTarget(url: string) {
  try {
    const { pathname } = setupRequestUrl(url);
    const route = decodeURI(pathname)
      .replace(/\/{2,}/g, "/")
      .replace(/\/$/, "");
    if (!routes.has(route)) return undefined;
    // Match the route handler's query decoding so both checks refer to the same thread.
    const thread = new URLSearchParams(url.split("?", 2)[1] ?? "").get("thread");
    return thread ? ThreadId.make(thread) : undefined;
  } catch {
    return undefined;
  }
}

const callerOf = (client: McpClientSession, request: HttpServerRequest.HttpServerRequest) =>
  ({
    sessionId: client.sessionId,
    label: client.label,
    access: client.access,
    linked: client.peerLink,
    senderThread: claimedSender(request.headers[SENDER_THREAD_HEADER]),
  }) satisfies McpClientCaller;

/** Gate upstream's three link routes before they read any transcript data. */
export const peerTranscriptAccess = HttpRouter.middleware(
  (handler) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const threadId = transcriptTarget(request.url);
      if (!threadId || request.headers.origin !== undefined) return yield* handler;
      if (isRecipeSetupThread(threadId)) return missing;

      const auth = yield* EnvironmentAuth;
      const verify = auth.authenticateMcpClient(request).pipe(Effect.option);
      const client = yield* verify;
      if (Option.isNone(client)) return refusal(401, "unauthorized");
      if (!client.value.peerLink) return refusal(403, "not_a_link_session");

      const settings = yield* ServerSettingsService;
      const enabled = settings.getSettings.pipe(
        Effect.map((current) => current.linkedEnvironmentsEnabled),
        Effect.orElseSucceed(() => false),
      );
      if (!(yield* enabled)) return refusal(403, "linked_environments_off");

      const threads = yield* ThreadManagementService;
      const reach = yield* makePeerReach;
      const link = callerOf(client.value, request);
      // Authorize before passing the claim to the shared grant check. This also keeps the
      // HTTP boundary closed if MCP is running on an earlier implementation of that check.
      const sender = yield* verifiedPeerSender(link);
      const authenticated = { ...link, senderThread: sender };
      const ownership = yield* Effect.context<Effect.Services<typeof unassignedScratchIds>>();
      const unassigned = unassignedScratchIds.pipe(Effect.provideContext(ownership));
      const canRead = Effect.gen(function* () {
        const current = yield* verify;
        if (
          Option.isNone(current) ||
          !current.value.peerLink ||
          current.value.sessionId !== link.sessionId ||
          !(yield* enabled)
        )
          return false;
        const shell = yield* threads.getThreadShell(threadId);
        if (!shell || shell.deletedAt !== null || (yield* unassigned).has(threadId)) return false;
        return yield* reach(authenticated, shell, "read", Effect.succeed(null));
      }).pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, request),
        Effect.orElseSucceed(() => false),
      );
      if (!(yield* canRead)) return missing;
      const response = yield* handler;
      if (!(yield* canRead)) return missing;
      if (response.body._tag !== "Stream") return response;

      const revoked = canRead.pipe(
        Effect.repeat({ schedule: Schedule.spaced("30 seconds"), until: (allowed) => !allowed }),
      );
      const checked = response.body.stream.pipe(
        Stream.takeWhileEffect(() => canRead),
        Stream.interruptWhen(revoked),
      );
      return HttpServerResponse.setBody(
        response,
        HttpBody.stream(checked, response.body.contentType),
      );
    }),
  { global: true },
);
