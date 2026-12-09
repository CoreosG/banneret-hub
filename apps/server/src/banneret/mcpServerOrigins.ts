import type {
  McpServerTransport,
  ProjectId,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  saveUpstreamMcpOrigins,
  upstreamMcpOrigins,
  type UpstreamMcpOrigin,
} from "./plugins/threadSettings.ts";
import { payloadHash } from "./sensitiveActions.ts";

type ServerKey = { readonly name: string; readonly projectId?: ProjectId };
type Writer = UpstreamMcpOrigin["writer"];
const writes = Semaphore.makeUnsafe(1);
const keyOf = ({ name, projectId }: ServerKey) => JSON.stringify([projectId ?? null, name]);
export const mcpServerTransport = (settings: ServerSettings, { name, projectId }: ServerKey) => {
  const servers =
    projectId === undefined
      ? settings.mcpServers
      : settings.projectSettingsOverrides[projectId]?.mcpServers;
  return servers && Object.hasOwn(servers, name) ? servers[name]?.transport : undefined;
};

export const mcpServerOrigin = (key: ServerKey, transport: McpServerTransport) =>
  writes.withPermits(1)(
    Effect.map(upstreamMcpOrigins, (origins) => {
      const entry = origins[keyOf(key)];
      return entry?.fingerprint === payloadHash(transport) ? entry.writer : undefined;
    }),
  );

export const effectiveMcpServerKey = (
  settings: ServerSettings,
  projectId: ProjectId | null,
  name: string,
): ServerKey => {
  if (projectId === null) return { name };
  const key = { projectId, name };
  return mcpServerTransport(settings, key) === undefined ? { name } : key;
};

export const mcpServerPatchKeys = (patch: ServerSettingsPatch): ReadonlyArray<ServerKey> => [
  ...Object.keys(patch.mcpServers ?? {}).map((name) => ({ name })),
  ...Object.entries(patch.projectSettingsOverrides ?? {}).flatMap(([projectId, overrides]) =>
    Object.keys(overrides?.mcpServers ?? {}).map((name) => ({
      name,
      projectId: projectId as ProjectId,
    })),
  ),
];

const record = <A, E, R>(
  settings: ServerSettingsService["Service"],
  keys: ReadonlyArray<ServerKey>,
  writer: Writer,
  operation: Effect.Effect<A, E, R>,
) =>
  writes.withPermits(1)(
    Effect.gen(function* () {
      const before = yield* settings.getSettings.pipe(Effect.option);
      if (Option.isNone(before)) return yield* operation;
      const origins = yield* upstreamMcpOrigins;
      return yield* operation.pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            if (writer === "owner" && Exit.isFailure(exit)) return;
            const after = yield* settings.getSettings.pipe(Effect.option);
            if (Option.isNone(after)) return;
            const changes = new Map<string, UpstreamMcpOrigin | undefined>();
            for (const key of keys) {
              const previous = mcpServerTransport(before.value, key);
              const next = mcpServerTransport(after.value, key);
              const id = keyOf(key);
              if (next === undefined) {
                if (origins[id] !== undefined) changes.set(id, undefined);
                continue;
              }
              const fingerprint = payloadHash(next);
              if (previous !== undefined && payloadHash(previous) === fingerprint) continue;
              const prior = origins[id];
              const origin =
                previous === undefined || writer !== "owner"
                  ? writer
                  : prior?.fingerprint === payloadHash(previous)
                    ? prior.writer
                    : undefined;
              changes.set(id, origin === undefined ? undefined : { writer: origin, fingerprint });
            }
            if (changes.size > 0)
              yield* saveUpstreamMcpOrigins(changes).pipe(Effect.ignore({ log: true }));
          }),
        ),
      );
    }),
  );

const storeContext = Effect.gen(function* () {
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const path = yield* Effect.serviceOption(Path.Path);
  const config = yield* Effect.serviceOption(ServerConfig);
  if (Option.isNone(fs) || Option.isNone(path) || Option.isNone(config)) return undefined;
  return Context.make(FileSystem.FileSystem, fs.value).pipe(
    Context.add(Path.Path, path.value),
    Context.add(ServerConfig, config.value),
  );
});

export const makeMcpOriginLookup = Effect.map(
  storeContext,
  (context) => (key: ServerKey, transport: McpServerTransport) =>
    context === undefined
      ? Effect.undefined
      : mcpServerOrigin(key, transport).pipe(Effect.provideContext(context)),
);

export const makeMcpOriginRecorder = Effect.gen(function* () {
  const settings = yield* Effect.serviceOption(ServerSettingsService);
  const context = yield* storeContext;
  return <A, E, R>(
    keys: ReadonlyArray<ServerKey>,
    writer: Writer,
    effect: Effect.Effect<A, E, R>,
  ) => {
    if (keys.length === 0 || Option.isNone(settings) || context === undefined) return effect;
    return record(settings.value, keys, writer, effect).pipe(Effect.provideContext(context));
  };
});

export const McpOriginRecorder = Context.Reference<
  Effect.Success<typeof makeMcpOriginRecorder> | undefined
>("banneret/McpOriginRecorder", { defaultValue: () => undefined });
