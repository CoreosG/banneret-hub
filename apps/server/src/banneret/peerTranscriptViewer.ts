import {
  PeerLinkThreadReadError,
  ThreadId,
  WS_METHODS,
  type EnvironmentId,
  type PeerLinkThreadHistoryInput,
  type PeerLinkThreadInput,
  type PeerLinkThreadItemInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { SENDER_THREAD_HEADER } from "../mcp/McpInvocationContext.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerThreadRelay from "../peer/PeerThreadRelay.ts";
import { isPrivateThread, publicThread } from "./chat/recipeSetupPrivacy.ts";
import { PeerSenderKeys, peerSenderCredential } from "./peerSenderIdentity.ts";

// Only the verified-person RPC wrapper below can supply the viewer's protected credential.
const ViewerHeaders = Context.Reference<Readonly<Record<string, string>>>(
  "banneret/PeerViewerHeaders",
  {
    defaultValue: () => ({}),
  },
);

const viewerClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(
    HttpClient.HttpClient,
    HttpClient.mapRequestEffect((request) =>
      Effect.map(ViewerHeaders, (headers) => HttpClientRequest.setHeaders(request, headers)),
    ),
  ),
).pipe(Layer.provide(FetchHttpClient.layer));

const noAccess = () =>
  new PeerLinkThreadReadError({
    reason: "thread_not_found",
    label: null,
    message: "That thread is no longer available.",
  });

const viewerSenderHeaders = Effect.fn("PeerTranscriptViewer.senderHeaders")(function* (
  keys: Context.Service.Shape<typeof PeerSenderKeys>,
  getThreadShell: ThreadManagementService["Service"]["getThreadShell"],
  environment: EnvironmentId,
  target: EnvironmentId,
  credentialFor: typeof peerSenderCredential,
) {
  const binding = keys.outgoing.find((key) => key.environmentId === target);
  if (!binding || !binding.threadId || isPrivateThread(binding.threadId)) return {};
  const shell = yield* getThreadShell(ThreadId.make(binding.threadId)).pipe(
    Effect.orElseSucceed(() => null),
  );
  if (!shell || !publicThread(shell) || shell.deletedAt !== null) return {};
  const proof = credentialFor(target, {
    environmentId: environment,
    threadId: shell.id,
    title: shell.title,
  });
  if (!proof["x-api-key"]) return {};
  return {
    [SENDER_THREAD_HEADER]: [environment, shell.id, Array.from(shell.title).slice(0, 200).join("")]
      .map((part) => encodeURIComponent(part.toWellFormed()))
      .join("/"),
    ...proof,
  };
});

export const installPeerTranscriptViewer = Effect.fnUntraced(function* (
  handlers: object,
  person: Effect.Effect<boolean>,
  credentialFor: typeof peerSenderCredential = peerSenderCredential,
) {
  const keys = yield* PeerSenderKeys;
  if (keys.outgoing.length === 0) return;
  const threads = yield* ThreadManagementService;
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const relay = Context.get(
    yield* Layer.build(PeerThreadRelay.layer.pipe(Layer.provide(viewerClient))).pipe(Effect.scoped),
    PeerThreadRelay.PeerThreadRelay,
  );
  const table = handlers as {
    [WS_METHODS.peerLinksSubscribeThread]: typeof relay.subscribe;
    [WS_METHODS.peerLinksThreadHistoryPage]: typeof relay.historyPage;
    [WS_METHODS.peerLinksThreadItem]: typeof relay.item;
  };
  const headers = (input: PeerLinkThreadInput) =>
    viewerSenderHeaders(
      keys,
      threads.getThreadShell,
      environment,
      input.environmentId,
      credentialFor,
    );
  const withViewer = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    proof: Readonly<Record<string, string>>,
  ) =>
    effect.pipe(
      Effect.provideService(ViewerHeaders, proof),
      // Do not forward a thread credential through an HTTP redirect.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    );

  const subscribe = table[WS_METHODS.peerLinksSubscribeThread];
  const historyPage = table[WS_METHODS.peerLinksThreadHistoryPage];
  const item = table[WS_METHODS.peerLinksThreadItem];
  table[WS_METHODS.peerLinksSubscribeThread] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        if (!(yield* person)) return subscribe(input);
        const proof = yield* headers(input);
        return relay.subscribe(input).pipe(
          Stream.takeWhileEffect(() => person),
          Stream.provideService(ViewerHeaders, proof),
          Stream.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        );
      }),
    );
  const read = Effect.fn("PeerTranscriptViewer.read")(function* <
    I extends PeerLinkThreadHistoryInput | PeerLinkThreadItemInput,
    A,
  >(
    input: I,
    original: (input: I) => Effect.Effect<A, PeerLinkThreadReadError>,
    forwarded: (input: I) => Effect.Effect<A, PeerLinkThreadReadError>,
  ) {
    if (!(yield* person)) return yield* original(input);
    const proof = yield* headers(input);
    const result = yield* withViewer(forwarded(input), proof);
    if (!(yield* person)) return yield* noAccess();
    return result;
  });
  table[WS_METHODS.peerLinksThreadHistoryPage] = (input) =>
    read(input, historyPage, relay.historyPage);
  table[WS_METHODS.peerLinksThreadItem] = (input) => read(input, item, relay.item);
});
