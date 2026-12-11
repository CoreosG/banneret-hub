import {
  OrchestrationV2GetTurnItemResult,
  OrchestrationV2LinkedSender,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadStreamItem,
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
  PEER_LINK_THREAD_STREAM_ROUTE,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { EnvironmentAuth, type McpClientSession } from "../auth/EnvironmentAuth.ts";
import { eventStreamResponse } from "../eventStreamResponse.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { subscribeOrchestrationV2Thread } from "../ws.ts";
import { isPrivateThread } from "./chat/recipeSetupPrivacy.ts";
import { makePeerReach } from "./crossWorkspacePeers.ts";
import { UnconfirmedCaller, withheldFromDevice } from "./deviceGate.ts";
import { timelineLock } from "./files/timelineTextAccess.ts";
import { deviceConfirmationRefusal, localMachineLabel } from "./deviceConfirmationRefusal.ts";
import { isUnconfirmedLink } from "./personSession.ts";
import { verifiedPeerSender } from "./peerSenderIdentity.ts";
import { unassignedScratchIds } from "./ScratchOwnership.ts";

/** How soon an idle stream ends after its access is withdrawn. */
const ACCESS_RECHECK_INTERVAL = Duration.seconds(30);
const NO_STORE = { "cache-control": "no-store" };

// The owner's thread types hold DateTime values; the JSON codec writes them as strings.
const encodeStreamItem = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(OrchestrationV2ThreadStreamItem)),
);
const encodeHistoryPage = Schema.encodeEffect(Schema.toCodecJson(OrchestrationV2ThreadHistoryPage));
const encodeItem = Schema.encodeEffect(Schema.toCodecJson(OrchestrationV2GetTurnItemResult));

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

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

const callerOf = (client: McpClientSession, request: HttpServerRequest.HttpServerRequest) =>
  ({
    sessionId: client.sessionId,
    label: client.label,
    access: client.access,
    linked: client.peerLink,
    senderThread: claimedSender(request.headers[McpInvocationContext.SENDER_THREAD_HEADER]),
  }) satisfies McpInvocationContext.McpClientCaller;

/** Check the authenticated link and the exact thread before reading its transcript. */
const admitLink = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
  const auth = yield* EnvironmentAuth;
  const settings = yield* ServerSettingsService;
  const linksEnabled = settings.getSettings.pipe(
    Effect.map((current) => current.linkedEnvironmentsEnabled),
    Effect.orElseSucceed(() => false),
  );
  // Verifying renews the link's session, as each `/mcp` call does.
  const verify = auth.authenticateMcpClient(request).pipe(Effect.option);
  const client = yield* verify;
  if (client._tag === "None") return refusal(401, "unauthorized");
  if (!client.value.peerLink) return refusal(403, "not_a_link_session");
  if (!(yield* linksEnabled)) return refusal(403, "linked_environments_off");
  const params = new URLSearchParams(request.url.split("?", 2)[1] ?? "");
  const target = params.get("thread");
  if (!target) return refusal(400, "invalid_request");
  const threadId = ThreadId.make(target);
  if (isPrivateThread(threadId)) return missing;

  const threads = yield* ThreadManagement.ThreadManagementService;
  const { reach } = yield* makePeerReach;
  const link = callerOf(client.value, request);
  const authenticated = { ...link, senderThread: yield* verifiedPeerSender(link) };
  const ownership = yield* Effect.context<Effect.Services<typeof unassignedScratchIds>>();
  const unassigned = unassignedScratchIds.pipe(Effect.provideContext(ownership));
  const allowed = Effect.fnUntraced(
    function* (access: McpClientSession["access"], release: boolean) {
      const shell = yield* threads.getThreadShell(threadId);
      if (!shell || shell.deletedAt !== null || (yield* unassigned).has(threadId)) return false;
      return yield* reach(
        { ...authenticated, access },
        shell,
        "read",
        Effect.succeed(null),
        release,
      );
    },
    Effect.provideService(HttpServerRequest.HttpServerRequest, request),
    Effect.orElseSucceed(() => false),
  );
  if (!(yield* allowed(link.access, false))) return missing;
  const device = yield* Effect.context<Effect.Services<ReturnType<typeof isUnconfirmedLink>>>();
  const withheld = withheldFromDevice({ threadId }).pipe(
    Effect.provideService(
      UnconfirmedCaller,
      isUnconfirmedLink(link.sessionId).pipe(Effect.provideContext(device)),
    ),
  );
  if (yield* withheld)
    return HttpServerResponse.jsonUnsafe(deviceConfirmationRefusal(yield* localMachineLabel), {
      status: 403,
      headers: NO_STORE,
    });

  const canRead = Effect.gen(function* () {
    const current = yield* verify;
    return (
      Option.isSome(current) &&
      current.value.peerLink &&
      current.value.sessionId === link.sessionId &&
      current.value.access === link.access &&
      (yield* linksEnabled) &&
      !(yield* withheld) &&
      (yield* allowed(current.value.access, true))
    );
  });
  return { threadId, params, canRead, linkExpiresAt: client.value.linkExpiresAt };
});

const withLinkExpiry = (
  response: HttpServerResponse.HttpServerResponse,
  linkExpiresAt: DateTime.Utc | undefined,
) =>
  linkExpiresAt === undefined
    ? response
    : HttpServerResponse.setHeader(
        response,
        McpInvocationContext.LINK_EXPIRES_AT_HEADER,
        DateTime.formatIso(linkExpiresAt),
      );

// The owner's thread subscription with a bounded snapshot: the same items, in the same order.
const streamRoute = HttpRouter.add(
  "GET",
  PEER_LINK_THREAD_STREAM_ROUTE,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const items = yield* subscribeOrchestrationV2Thread({
      threadId: admitted.threadId,
      acceptBoundedSnapshot: true,
    }).pipe(Effect.option);
    if (!(yield* admitted.canRead)) return missing;
    if (items._tag === "None") return refusal(500, "thread_read_failed");
    return withLinkExpiry(
      eventStreamResponse(
        items.value.pipe(
          // A failed read closes the response; the linking environment reports it and reconnects.
          Stream.catchCause(() => Stream.empty),
          Stream.takeWhileEffect(() => admitted.canRead),
          Stream.interruptWhen(
            admitted.canRead.pipe(
              Effect.repeat({
                schedule: Schedule.spaced(ACCESS_RECHECK_INTERVAL),
                until: (allowed) => !allowed,
              }),
            ),
          ),
        ),
        encodeStreamItem,
      ),
      admitted.linkExpiresAt,
    );
  }),
);

const historyRoute = HttpRouter.add(
  "GET",
  PEER_LINK_THREAD_HISTORY_ROUTE,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const cursor = admitted.params.get("cursor");
    if (!cursor) return refusal(400, "invalid_request");
    const threads = yield* ThreadManagement.ThreadManagementService;
    const lock = yield* timelineLock;
    const body = yield* threads
      .getThreadHistoryPage(admitted.threadId, cursor)
      .pipe(Effect.flatMap(lock.page), Effect.flatMap(encodeHistoryPage), Effect.option);
    if (!(yield* admitted.canRead)) return missing;
    if (body._tag === "None") return refusal(500, "thread_read_failed");
    return withLinkExpiry(
      HttpServerResponse.jsonUnsafe(body.value, { headers: NO_STORE }),
      admitted.linkExpiresAt,
    );
  }),
);

const itemRoute = HttpRouter.add(
  "GET",
  PEER_LINK_THREAD_ITEM_ROUTE,
  Effect.gen(function* () {
    const admitted = yield* admitLink;
    if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
    const itemId = admitted.params.get("item");
    if (!itemId) return refusal(400, "invalid_request");
    const threads = yield* ThreadManagement.ThreadManagementService;
    const lock = yield* timelineLock;
    const body = yield* threads
      .getTurnItem({ threadId: admitted.threadId, itemId: TurnItemId.make(itemId) })
      .pipe(Effect.flatMap(lock.itemResult), Effect.flatMap(encodeItem), Effect.option);
    if (!(yield* admitted.canRead)) return missing;
    if (body._tag === "None") return refusal(500, "thread_read_failed");
    return withLinkExpiry(
      HttpServerResponse.jsonUnsafe(body.value, { headers: NO_STORE }),
      admitted.linkExpiresAt,
    );
  }),
);

/** What an environment serves of its threads to the environments linked to it. */
export const layer = Layer.mergeAll(streamRoute, historyRoute, itemRoute);
