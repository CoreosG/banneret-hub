// Banneret Hub: the device rule over the whole WebSocket table. An unconfirmed device is closed by
// default: a handler this file does not list serves it only what the call names, and only when none
// of that is company work. A new handler needs nothing here to be safe.
import type {
  EnvironmentAuthorizationError,
  PreviewEvent,
  TerminalMetadataStreamEvent,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Rpc from "effect/rpc/Rpc";

import {
  confirmationArrives,
  deviceGateClosed,
  deviceRefusal,
  folderWithheld,
  namedPlaces,
  reachableByDevice,
  UnconfirmedCaller,
  withheldFromDevice,
  type FolderOwner,
} from "./deviceGate.ts";
import { workspacePolicyChanges } from "./workspacePolicy.ts";

/** Served whatever they name: what the app needs to connect and to ask for the confirmation. */
export const deviceAlwaysOpen: ReadonlySet<string> = new Set([
  "server.probe",
  "server.getConfig",
  "subscribeServerConfig",
  "subscribeServerLifecycle",
  "subscribeAuthAccess",
  "server.banneretFirstDeviceChanges",
  "server.banneretPersonDevices",
  "server.banneretFeaturesWatch",
  "server.banneretSettingsWatch",
  "banneretWorkspaces.list",
  "banneretRelay.status",
]);

const unless = <T>(item: T, threadId: string) =>
  Effect.map(withheldFromDevice({ threadId }), (held) => (held ? [] : [item]));

/** Feeds whose items each name a thread, which the gate narrows item by item. */
const narrowedFeeds: Record<string, (item: never) => Effect.Effect<ReadonlyArray<unknown>>> = {
  subscribeTerminalMetadata: (event: TerminalMetadataStreamEvent) => {
    if (event.type === "upsert") return unless(event, event.terminal.threadId);
    if (event.type !== "snapshot") return Effect.succeed([event]);
    return Effect.map(
      reachableByDevice(event.terminals, ({ threadId }) => ({ threadId })),
      (terminals) => [{ ...event, terminals }],
    );
  },
  subscribePreviewEvents: (event: PreviewEvent) => unless(event, event.threadId),
};

/** Lists that drop company rows: the thread lists through `reachableByDevice`, the feeds above. */
export const deviceFilteredLists: ReadonlySet<string> = new Set([
  "orchestration.subscribeShell",
  "orchestration.getArchivedShellSnapshot",
  "orchestration.getOlderSettledThreads",
  "orchestration.searchThreads",
  ...Object.keys(narrowedFeeds),
]);

/** Served when they name nothing: they carry nothing a workspace owns. */
export const deviceOpenUnnamed: ReadonlySet<string> = new Set([
  "attachments.createUploadUrl",
  "attachments.delete",
  "banneret.tailscaleLogin",
  "banneretWorkspaces.scratchOwners",
  "cloud.getRelayClientStatus",
  "device.detail",
  "device.list",
  "mcpGateway.serverIcons",
  "mcpGateway.servers",
  "memory.getSetting",
  "memory.personalNotes",
  "peerLinks.list",
  "peerLinks.names",
  "preview.reportProfiles",
  "projects.createNew",
  "projects.ensureScratch",
  "provider.auth.subscribe",
  "provider.chatgpt.handoff.subscribe",
  "provider.install.subscribe",
  "server.banneretMemoryBudget",
  "server.banneretMemoryModels",
  "server.discoverSourceControl",
  "server.getHostResources",
  "server.getNpmRelease",
  "server.getProviderRuntimeModeLimits",
  "server.getSettings",
  "server.listAcpRegistryProviders",
  "server.listTextGeneratorModels",
  "server.refreshProviders",
  "server.reportClientActivity",
  "server.searchAcpRegistry",
  "skills.getSetting",
  "subscribeDeviceState",
  "subscribeHtmlPreviewTheme",
  "tools.agentMcpServers",
]);

// These assets name no thread. An attachment's id is only learned by reading its thread.
const unplacedAssets = new Set(["attachment", "native-app-icon", "environment-theme-background"]);
const isUnplacedAsset = (method: string, input: unknown) =>
  method === "assets.createUrl" &&
  unplacedAssets.has((input as { resource?: { _tag?: string } } | null)?.resource?._tag ?? "");

type Verdict = "served" | "company" | "unlisted";
// A handler's original RPC tag supplies its payload, error and service types.
type HandlerValue =
  | Effect.Effect<unknown, EnvironmentAuthorizationError>
  | Stream.Stream<unknown, EnvironmentAuthorizationError>;
type Handler = (input: unknown, options: unknown) => Rpc.WrapperOr<HandlerValue>;

const isStream = (
  value: HandlerValue,
): value is Stream.Stream<unknown, EnvironmentAuthorizationError> => Stream.isStream(value);

export function installDeviceGate(
  handlers: object,
  unconfirmed: Effect.Effect<boolean>,
  folders: Effect.Effect<ReadonlyArray<FolderOwner>>,
  machine = "this machine",
) {
  const refusal = Effect.failSync(() => deviceRefusal(machine));
  const judge = Effect.fnUntraced(function* (method: string, input: unknown) {
    if (!(yield* deviceGateClosed)) return "served" satisfies Verdict as Verdict;
    if (deviceAlwaysOpen.has(method) || isUnplacedAsset(method, input)) return "served";
    const places = namedPlaces(input);
    if (places.length === 0)
      return deviceOpenUnnamed.has(method) || deviceFilteredLists.has(method)
        ? "served"
        : "unlisted";
    let owners: ReadonlyArray<FolderOwner> | undefined;
    for (const place of places) {
      const held =
        place.folder === undefined
          ? yield* withheldFromDevice(place)
          : yield* folderWithheld(place.folder, (owners ??= yield* folders));
      if (held) return "company";
    }
    return "served";
  });
  const table = handlers as Record<string, Handler>;
  for (const [method, handle] of Object.entries(table)) {
    table[method] = (input, options) => {
      const verdict = judge(method, input).pipe(
        Effect.provideService(UnconfirmedCaller, unconfirmed),
      );
      return Rpc.wrapMap(handle(input, options), (response) => {
        if (!isStream(response))
          return Effect.flatMap(verdict, (found) =>
            found === "served"
              ? Effect.provideService(response, UnconfirmedCaller, unconfirmed)
              : refusal,
          );
        const narrow = narrowedFeeds[method] as
          | ((item: unknown) => Effect.Effect<ReadonlyArray<unknown>>)
          | undefined;
        const served = Stream.provideService(
          narrow
            ? response.pipe(Stream.mapEffect(narrow), Stream.flatMap(Stream.fromIterable))
            : response,
          UnconfirmedCaller,
          unconfirmed,
        );
        // A stream that names something ends if a role starts asking while it is open.
        const watched =
          namedPlaces(input).length === 0
            ? served
            : Stream.merge(
                served,
                workspacePolicyChanges.pipe(
                  Stream.drop(1),
                  Stream.mapEffect(() =>
                    Effect.flatMap(verdict, (found) =>
                      found === "served" ? Effect.void : refusal,
                    ),
                  ),
                  Stream.drain,
                ),
                { haltStrategy: "left" },
              );
        return Stream.unwrap(
          Effect.flatMap(verdict, (found) => {
            if (found === "served") return Effect.succeed(watched);
            if (found === "company") return refusal;
            // A feed that names nothing stays quiet, so the app does not retry it, and starts
            // once the device is confirmed.
            return Effect.succeed(
              Stream.unwrap(
                Effect.as(
                  Effect.provideService(confirmationArrives, UnconfirmedCaller, unconfirmed),
                  watched,
                ),
              ),
            );
          }),
        );
      });
    };
  }
}
