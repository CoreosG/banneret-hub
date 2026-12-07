import {
  AuthOrchestrationReadScope,
  BANNERET_RECIPE_WS_METHODS,
  EnvironmentAuthorizationError,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadShellSnapshot,
  type OrchestrationV2ShellStreamItem,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpServerResponse } from "effect/http";
import { ServerConfig } from "../../config.ts";
import { isVerifiedPersonSession } from "../personSession.ts";

export class RecipeSetupOwner extends Context.Reference<Effect.Effect<boolean>>(
  "banneret/RecipeSetupOwner",
  { defaultValue: () => Effect.succeed(false) },
) {}

export const withSetupOwner = (owner: Effect.Effect<boolean>) =>
  Effect.provideService(RecipeSetupOwner, owner);

export const makeSetupOwnerCheck = Effect.fnUntraced(function* (
  ...args: Parameters<typeof isVerifiedPersonSession>
) {
  const context =
    yield* Effect.context<Effect.Services<ReturnType<typeof isVerifiedPersonSession>>>();
  return isVerifiedPersonSession(...args).pipe(Effect.provideContext(context));
});

// Only the setup RPC creates threads in this namespace. Each Hub has one local
// person, represented across devices by verified person sessions on that Hub.
export const isRecipeSetupThread = (id: string) => id.startsWith("recipe-setup-");

export const publicThread = (thread: { readonly id: string }) => !isRecipeSetupThread(thread.id);

const methods = ORCHESTRATION_V2_WS_METHODS;
const ownerMethods: ReadonlySet<string> = new Set([
  BANNERET_RECIPE_WS_METHODS.startSetup,
  BANNERET_RECIPE_WS_METHODS.readSetup,
  methods.getThreadProjection,
  methods.getTurnItem,
  methods.subscribeThread,
  methods.subscribePromptSuggestion,
  methods.subscribeCommandOutput,
  methods.searchThread,
  methods.searchThreadStream,
  methods.forceStopThread,
]);

const ownerCommands: ReadonlySet<string> = new Set([
  "message.dispatch",
  "thread.visit",
  "thread.mark-unread",
  "thread.delete",
  "thread.archive",
  "thread.unarchive",
  "thread.stop",
  "thread.model-selection.set",
  "thread.user-input.dismiss",
  "run.interrupt",
  "runtime-request.respond",
  "queued-run.cancel",
  "queued-run.edit",
  "queued-run.start",
]);

// Named RPC arguments can embed a thread reference in a command, a scope or a batch.
function namesSetupThread(payload: unknown): boolean {
  if (typeof payload === "string") return isRecipeSetupThread(payload);
  if (Array.isArray(payload)) return payload.some(namesSetupThread);
  if (payload === null || typeof payload !== "object") return false;
  return Object.entries(payload).some(([key, value]) => {
    if (typeof value !== "string") return namesSetupThread(value);
    return (
      /^recipe-setup-[a-f0-9-]{36}$/.test(value) ||
      (/(?:^thread$|threadIds?$)/i.test(key) && isRecipeSetupThread(value))
    );
  });
}

export function setupRpcAccess(method: string, payload: unknown): "public" | "owner" | "deny" {
  if (!namesSetupThread(payload)) return "public";
  if (ownerMethods.has(method)) return "owner";
  if (method === methods.dispatchCommand && payload && typeof payload === "object") {
    const command = "command" in payload ? payload.command : payload;
    if (
      command &&
      typeof command === "object" &&
      "type" in command &&
      typeof command.type === "string" &&
      ownerCommands.has(command.type)
    )
      return "owner";
  }
  return "deny";
}

const publicShellSnapshot = <T extends OrchestrationV2ThreadShellSnapshot>(snapshot: T): T => ({
  ...snapshot,
  threads: snapshot.threads.filter(publicThread),
  archivedThreads: snapshot.archivedThreads.filter(publicThread),
});

function filterSetupShell(
  owner: Effect.Effect<boolean>,
  item: OrchestrationV2ShellStreamItem,
): Effect.Effect<ReadonlyArray<OrchestrationV2ShellStreamItem>> {
  switch (item.kind) {
    case "snapshot":
      return Effect.map(owner, (verified) => [
        verified
          ? item
          : {
              ...item,
              snapshot: publicShellSnapshot(item.snapshot),
            },
      ]);
    case "thread.updated":
    case "thread.removed":
      if (isRecipeSetupThread(item.kind === "thread.updated" ? item.thread.id : item.threadId)) {
        return Effect.map(owner, (verified) => (verified ? [item] : []));
      }
  }
  return Effect.succeed([item]);
}

export function guardSetupRpc<A, E, R>(
  method: string,
  payload: unknown,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | EnvironmentAuthorizationError, R> {
  const access = setupRpcAccess(method, payload);
  if (access === "public") return effect;
  return Effect.gen(function* () {
    const owner = yield* RecipeSetupOwner;
    if (access !== "owner" || !(yield* owner)) {
      return yield* new EnvironmentAuthorizationError({
        message: "This setup chat is private.",
        requiredScope: AuthOrchestrationReadScope,
      });
    }
    return yield* effect;
  });
}

export function onlySetupOwnerShell<E, R>(
  stream: Stream.Stream<OrchestrationV2ShellStreamItem, E, R>,
  owner: Effect.Effect<boolean>,
) {
  return stream.pipe(
    Stream.mapEffect((item) => filterSetupShell(owner, item)),
    Stream.flatMap(Stream.fromIterable),
  );
}

export function onlySetupOwnerSnapshot<
  T extends OrchestrationV2ThreadShellSnapshot | { readonly resumable: true },
>(snapshot: T) {
  if ("resumable" in snapshot) return Effect.succeed(snapshot);
  return Effect.gen(function* () {
    const owner = yield* RecipeSetupOwner;
    return (yield* owner) ? snapshot : publicShellSnapshot(snapshot);
  });
}

// A leading double slash is still a path to the HTTP router, not an authority.
export const setupRequestUrl = (url: string) =>
  new URL(url.startsWith("/") ? "http://localhost" + url : url, "http://localhost");

function setupHttpAccess(requestUrl: string): "public" | "owner" | "deny" {
  const { pathname, searchParams } = setupRequestUrl(requestUrl);
  const parts = pathname.split("/").map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  const privatePath = parts.some(isRecipeSetupThread);
  if (!privatePath && ![...searchParams.values()].some(isRecipeSetupThread)) return "public";
  if (
    parts[1] === "api" &&
    parts[2] === "orchestration" &&
    parts[3] === "threads" &&
    isRecipeSetupThread(parts[4] ?? "") &&
    (parts.length === 5 || parts[5] === "bounded" || parts[5] === "history")
  )
    return "owner";
  return "deny";
}

export function withSetupHttpPrivacy<E, R>(
  request: { readonly url: string },
  owner: Effect.Effect<boolean>,
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) {
  const access = setupHttpAccess(request.url);
  const withOwner = effect.pipe(Effect.provideService(RecipeSetupOwner, owner));
  if (access === "public") return withOwner;
  return Effect.flatMap(access === "owner" ? owner : Effect.succeed(false), (verified) =>
    verified
      ? withOwner
      : Effect.succeed(
          HttpServerResponse.jsonUnsafe({ reason: "thread_not_found" }, { status: 404 }),
        ),
  );
}

export const protectSetupHttp = Effect.fnUntraced(function* (
  auth: Parameters<typeof isVerifiedPersonSession>[1],
) {
  const config = yield* Effect.serviceOption(ServerConfig);
  return (
    request: { readonly url: string },
    session: Parameters<typeof isVerifiedPersonSession>[0],
  ) =>
    <E, R>(effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
      withSetupHttpPrivacy(
        request,
        Option.isSome(config)
          ? isVerifiedPersonSession(session, auth).pipe(
              Effect.provideService(ServerConfig, config.value),
            )
          : Effect.succeed(false),
        effect,
      );
});

export const onlySetupOwnerThread =
  (threadId: string, owner: Effect.Effect<boolean>) =>
  <A, E, R>(stream: Stream.Stream<A, E, R>) =>
    isRecipeSetupThread(threadId) ? stream.pipe(Stream.takeWhileEffect(() => owner)) : stream;
