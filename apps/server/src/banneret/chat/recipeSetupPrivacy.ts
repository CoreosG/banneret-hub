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
import { isUnconfirmedDevice, isVerifiedPersonSession } from "../personSession.ts";
import { deviceAccessChanges, reachableByDevice, withheldFromDevice } from "../deviceGate.ts";
import { withDeviceHttpGate } from "../deviceGateHttp.ts";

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

interface ThreadRow {
  readonly id: string;
  readonly projectId?: string | undefined;
  readonly lineage?: { readonly rootThreadId: string } | undefined;
}

const threadPlace = ({ id, projectId }: ThreadRow) => ({
  threadId: id,
  ...(projectId && { projectId }),
});

/**
 * The thread filter every list goes through: a private chat only for its person, and company work
 * only on a confirmed device.
 */
export const visibleThreads = <T extends ThreadRow>(threads: ReadonlyArray<T>, owner: boolean) =>
  reachableByDevice(owner ? threads : threads.filter(publicThread), threadPlace);

/** The same, for rows that carry only a thread's id. */
export const visibleByThreadId = <T>(rows: ReadonlyArray<T>, idOf: (row: T) => string) =>
  reachableByDevice(
    rows.filter((row) => !isPrivateThread(idOf(row))),
    (row) => ({ threadId: idOf(row) }),
  );

export const visibleProjects = <T extends { readonly id: string }>(projects: ReadonlyArray<T>) =>
  reachableByDevice(projects, (project) => ({ projectId: project.id }));

export const visibleSnapshot = <
  T extends {
    readonly threads: ReadonlyArray<ThreadRow>;
    readonly archivedThreads?: ReadonlyArray<ThreadRow>;
    readonly projects?: ReadonlyArray<{ readonly id: string }>;
  },
>(
  snapshot: T,
  owner: boolean,
) =>
  Effect.all([
    visibleThreads(snapshot.threads, owner),
    visibleThreads(snapshot.archivedThreads ?? [], owner),
    visibleProjects(snapshot.projects ?? []),
  ]).pipe(
    Effect.map(
      ([threads, archivedThreads, projects]) =>
        ({
          ...snapshot,
          threads,
          ...(snapshot.archivedThreads && { archivedThreads }),
          ...(snapshot.projects && { projects }),
        }) as T,
    ),
  );

function filterSetupShell(
  owner: Effect.Effect<boolean>,
  item: OrchestrationV2ShellStreamItem,
): Effect.Effect<ReadonlyArray<OrchestrationV2ShellStreamItem>> {
  const keep = Effect.fnUntraced(function* (
    personOnly: boolean,
    place?: Parameters<typeof withheldFromDevice>[0],
  ) {
    if (personOnly && !(yield* owner)) return [];
    return place && (yield* withheldFromDevice(place)) ? [] : [item];
  });
  switch (item.kind) {
    case "snapshot":
      return owner.pipe(
        Effect.flatMap((verified) => visibleSnapshot(item.snapshot, verified)),
        Effect.map((snapshot) => [{ ...item, snapshot }]),
      );
    case "thread.updated":
      return keep(!publicThread(item.thread), threadPlace(item.thread));
    case "thread.patched":
      return keep(isPrivateThread(item.threadId), { threadId: item.threadId });
    case "project.updated":
      return keep(false, { projectId: item.project.id });
    // A removal carries only an id, and a removed thread can no longer be placed.
    case "thread.removed":
      return keep(isPrivateThread(item.threadId));
    default:
      return Effect.succeed([item]);
  }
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
  const filtered = stream.pipe(
    Stream.mapEffect((item) => filterSetupShell(owner, item)),
    Stream.flatMap(Stream.fromIterable),
  );
  // The app reloads its list when told to: company work appears after the code, and leaves a
  // cached list when a role starts asking.
  const reload = Stream.fromEffect(deviceAccessChanges).pipe(
    Stream.as({ kind: "snapshot-required" } as const),
  );
  return Stream.merge(filtered, reload, { haltStrategy: "left" });
}

export function onlySetupOwnerSnapshot<
  T extends OrchestrationV2ThreadShellSnapshot | { readonly resumable: true },
>(snapshot: T) {
  if ("resumable" in snapshot) return Effect.succeed(snapshot);
  return Effect.gen(function* () {
    const owner = yield* RecipeSetupOwner;
    // The narrowing above makes `visibleSnapshot` infer its bound instead of the snapshot's type.
    return (yield* visibleSnapshot(snapshot, yield* owner)) as T;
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
  ) => {
    const ask = (check: typeof isVerifiedPersonSession, without: boolean) =>
      Option.isSome(config)
        ? check(session, auth).pipe(Effect.provideService(ServerConfig, config.value))
        : Effect.succeed(without);
    // Privacy first, so a private chat stays "not found" rather than "confirm this device".
    return <E, R>(effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
      withSetupHttpPrivacy(
        request,
        ask(isVerifiedPersonSession, false),
        withDeviceHttpGate(request, ask(isUnconfirmedDevice, true), effect),
      );
  };
});

export const onlySetupOwnerThread =
  (threadId: string, owner: Effect.Effect<boolean>) =>
  <A, E, R>(stream: Stream.Stream<A, E, R>) =>
    isPrivateThread(threadId) ? stream.pipe(Stream.takeWhileEffect(() => owner)) : stream;
