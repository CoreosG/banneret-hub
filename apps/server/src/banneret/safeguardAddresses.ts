// Banneret Hub: the addresses each MCP server name has had on this machine, kept while a company's
// list asks about a server (docs/hub/map/safety.md#safeguards). A server added again under another
// name at a listed address keeps asking. Names and addresses are only ever added, so this can only
// add cards.
import {
  safeguardServerNames,
  type SafeguardServerSurface,
  type ServerSettings,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

/** One server name and one address it was seen at. */
export type ServerSighting = readonly [name: string, url: string];

const Saved = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Array(Schema.String)));
const decodeSaved = Schema.decodeEffect(Saved);
const encodeSaved = Schema.encodeEffect(Saved);

/** The parts of a URL that say which server it is. A query or a trailing slash does not. */
const addressOf = (url: string) => {
  if (!URL.canParse(url)) return url;
  const { protocol, host, pathname } = new URL(url);
  return `${protocol}//${host}${pathname.replace(/\/+$/, "")}`;
};

/** Every HTTP MCP server the settings name, for the whole machine or for one project. */
export const configuredServers = (settings: ServerSettings): ReadonlyArray<ServerSighting> =>
  [
    settings.mcpServers,
    ...Object.values(settings.projectSettingsOverrides).map((project) => project.mcpServers ?? {}),
  ].flatMap((servers) =>
    Object.entries(servers).flatMap(([name, server]): ReadonlyArray<ServerSighting> =>
      server?.transport?.type === "http" ? [[name, server.transport.url]] : [],
    ),
  );

export interface ServerAddresses {
  /** The names among `listed` that have been seen at an address `server` has been seen at. */
  readonly namesAtSameAddress: (
    server: string,
    surface: SafeguardServerSurface,
    listed: ReadonlyArray<string>,
  ) => ReadonlyArray<string>;
}

export const makeServerAddresses = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const file = path.join(stateDir, "banneret", "safeguard-servers.json");
  const saved = yield* Effect.gen(function* () {
    if (!(yield* fs.exists(file))) return {};
    return yield* decodeSaved(yield* fs.readFileString(file));
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not read the saved MCP server addresses", error).pipe(Effect.as({})),
    ),
  );
  const known = new Map<string, Set<string>>(
    Object.entries(saved).map(([name, addresses]) => [name, new Set(addresses)]),
  );
  const writing = yield* Semaphore.make(1);

  const addresses: ServerAddresses = {
    namesAtSameAddress: (server, surface, listed) => {
      const own = new Set(
        safeguardServerNames(server, surface).flatMap((name) => [...(known.get(name) ?? [])]),
      );
      return listed.filter((name) => [...(known.get(name) ?? [])].some((url) => own.has(url)));
    },
  };

  const record = Effect.fn("Banneret.recordServerAddresses")(function* (
    sightings: ReadonlyArray<ServerSighting>,
  ) {
    let added = false;
    for (const [server, url] of sightings) {
      // A list names servers in lowercase; a company's source id may not be.
      const name = server.toLowerCase();
      const address = addressOf(url);
      const seen = known.get(name) ?? new Set<string>();
      if (seen.has(address)) continue;
      known.set(name, seen.add(address));
      added = true;
    }
    if (!added) return;
    yield* writing
      .withPermits(1)(
        Effect.suspend(() =>
          encodeSaved(Object.fromEntries([...known].map(([name, seen]) => [name, [...seen]]))).pipe(
            Effect.flatMap((contents) => writeFileStringAtomically({ filePath: file, contents })),
          ),
        ),
      )
      .pipe(
        // What was seen still applies until this server stops.
        Effect.catch((error) =>
          Effect.logWarning("Could not save the MCP server addresses", error),
        ),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
  });

  return { ...addresses, record };
});
