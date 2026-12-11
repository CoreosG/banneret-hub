import {
  AuthOrchestrationReadScope,
  BANNERET_RECIPE_WS_METHODS,
  EnvironmentAuthorizationError,
  ORCHESTRATION_V2_WS_METHODS,
  isPersonaChatThread,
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

/** A chat only its person may see: a recipe setup chat, or a personal chat with a company persona. */
export const isPrivateThread = (id: string) => isRecipeSetupThread(id) || isPersonaChatThread(id);

/** Whether others may learn of the thread; a persona chat's delegated threads stay private too. */
export const publicThread = (thread: {
  readonly id: string;
  readonly lineage?: { readonly rootThreadId: string } | undefined;
}) => !isPrivateThread(thread.id) && !isPersonaChatThread(thread.lineage?.rootThreadId ?? "");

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
function namesThread(payload: unknown, matches: (id: string) => boolean, exact: RegExp): boolean {
  if (typeof payload === "string") return matches(payload);
  if (Array.isArray(payload)) return payload.some((entry) => namesThread(entry, matches, exact));
  if (payload === null || typeof payload !== "object") return false;
  return Object.entries(payload).some(([key, value]) => {
    if (typeof value !== "string") return namesThread(value, matches, exact);
    return exact.test(value) || (/(?:^thread$|threadIds?$)/i.test(key) && matches(value));
  });
}

// A persona chat works like any chat for its person, but it never leaves its folder or this machine.
const relocating = /move|handoff|transfer|fork|guest|share(?!Reply)|continue|createFromThread/i;
export const relocatingCommands: ReadonlySet<string> = new Set([
  "thread.create",
  "thread.fork",
  "thread.workspace.move",
  "thread.project.adopt-folder",
  "thread.handoff.update",
  "thread.guest-share.open",
  "thread.guest-share.redeem",
]);

function commandType(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const command = "command" in payload ? payload.command : payload;
  return command && typeof command === "object" && "type" in command
    ? String(command.type)
    : undefined;
}

export function setupRpcAccess(method: string, payload: unknown): "public" | "owner" | "deny" {
  if (!namesThread(payload, isRecipeSetupThread, /^recipe-setup-[a-f0-9-]{36}$/)) {
    if (!namesThread(payload, isPersonaChatThread, /^persona-chat-[a-f0-9-]{36}$/)) return "public";
    if (method === methods.dispatchCommand)
      return relocatingCommands.has(commandType(payload) ?? "") ? "deny" : "owner";
    return relocating.test(method) ? "deny" : "owner";
  }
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
      if (
        item.kind === "thread.updated" ? !publicThread(item.thread) : isPrivateThread(item.threadId)
      ) {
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
        message: "This chat is private.",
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
const setupRequestUrl = (url: string) =>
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
  const named = [...parts, ...searchParams.values()];
  if (!named.some(isRecipeSetupThread)) return named.some(isPersonaChatThread) ? "owner" : "public";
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
    isPrivateThread(threadId) ? stream.pipe(Stream.takeWhileEffect(() => owner)) : stream;
