// Banneret Hub: the device rule over the whole WebSocket table. An unconfirmed device is closed by
// default: a handler this file does not list serves it only what the call names, and only when none
// of that is company work. A new handler needs nothing here to be safe.
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Rpc } from "effect/rpc";

import {
  confirmationArrives,
  deviceGateClosed,
  deviceRefusal,
  folderWithheld,
  namedPlaces,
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

/** Lists that drop company rows themselves, through `reachableByDevice`. */
export const deviceFilteredLists: ReadonlySet<string> = new Set([
  "orchestration.subscribeShell",
  "orchestration.getArchivedShellSnapshot",
  "orchestration.getOlderSettledThreads",
  "orchestration.searchThreads",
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
  "projects.createNew",
  "projects.ensureScratch",
  "provider.auth.subscribe",
  "provider.chatgpt.handoff.subscribe",
  "provider.install.subscribe",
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
]);

// These assets name no thread. An attachment's id is only learned by reading its thread.
const unplacedAssets = new Set(["attachment", "native-app-icon", "environment-theme-background"]);
const isUnplacedAsset = (method: string, input: unknown) =>
  method === "assets.createUrl" &&
  unplacedAssets.has((input as { resource?: { _tag?: string } } | null)?.resource?._tag ?? "");

type Verdict = "served" | "company" | "unlisted";
type Handler = (
  input: unknown,
  options?: unknown,
) => Parameters<typeof Rpc.wrapMap>[0] & (Effect.Effect<unknown> | Stream.Stream<unknown>);

export function installDeviceGate(
  handlers: object,
  unconfirmed: Effect.Effect<boolean>,
  folders: Effect.Effect<ReadonlyArray<FolderOwner>>,
  machine = "this machine",
) {
  const refusal = Effect.suspend(() => Effect.fail(deviceRefusal(machine)));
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
        if (!Stream.isStream(response))
          return Effect.flatMap(verdict, (found) =>
            found === "served"
              ? Effect.provideService(
                  response as Effect.Effect<unknown>,
                  UnconfirmedCaller,
                  unconfirmed,
                )
              : refusal,
          );
        const served = Stream.provideService(
          response as Stream.Stream<unknown>,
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
