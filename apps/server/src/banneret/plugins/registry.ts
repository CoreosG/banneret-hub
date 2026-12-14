import { featureEnabled } from "../Features.ts";
// oxlint-disable effecttsgo/global-fetch -- manifest discovery rejects redirects and never sends the plugin credential.
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
// oxlint-disable effecttsgo/node-builtin-import -- hashes the workspace id for a secret-store filename.
import * as NodeCrypto from "node:crypto";
import { type PluginTarget, TaskLeaseError, parseBanneretRelayAddress } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";
import * as Secrets from "../../auth/ServerSecretStore.ts";
import { readForMemory } from "../Workspaces.ts";
import { readCapped } from "../relay/RelayClient.ts";

interface ContractVersion {
  readonly version: number;
  /** Set once the version is deprecated: the last day it is accepted, as YYYY-MM-DD. */
  readonly removalDate?: string;
}
/** The plugin contract versions this Hub accepts. docs/banneret/plugin-contract-versions.md. */
const PLUGIN_CONTRACT_VERSIONS: ReadonlyArray<ContractVersion> = [{ version: 1 }];

export function checkContractVersion(
  declared: unknown,
  today: string,
  versions = PLUGIN_CONTRACT_VERSIONS,
): { readonly refused?: string; readonly warning?: string; readonly removalDate?: string } {
  const accepted = versions.filter((v) => !v.removalDate || today <= v.removalDate);
  const numbers = accepted.map((v) => v.version);
  const range =
    numbers.length === 0
      ? "No supported versions remain. Update Banneret Hub."
      : numbers.length === 1
        ? `This Hub accepts version ${numbers[0]}.`
        : `This Hub accepts versions ${Math.min(...numbers)} to ${Math.max(...numbers)}.`;
  if (typeof declared !== "number" || !Number.isSafeInteger(declared) || declared < 1)
    return { refused: `plugin.json needs contractVersion, a positive whole number. ${range}` };
  const match = accepted.find((v) => v.version === declared);
  if (!match) return { refused: `This plugin uses contract version ${declared}. ${range}` };
  return match.removalDate
    ? {
        warning: `Plugin contract version ${declared} is deprecated. This Hub accepts it until ${match.removalDate}.`,
        removalDate: match.removalDate,
      }
    : {};
}

/** A plugin saved before manifests declared a version has none, and keeps working. */
const checkSaved = (
  declared: number | undefined,
  today: string,
  versions?: typeof PLUGIN_CONTRACT_VERSIONS,
) => (declared === undefined ? {} : checkContractVersion(declared, today, versions));
const currentDate = DateTime.now.pipe(Effect.map(DateTime.formatIsoDateUtc));

const manifestSchema = Schema.Struct({
  // Required to add a plugin (checked before decoding); optional so earlier saved ones still decode.
  contractVersion: Schema.optionalKey(Schema.Number),
  source: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/)),
  description: Schema.NonEmptyString,
  auth: Schema.Literals(["per-user-token", "service"]),
  capabilities: Schema.NonEmptyArray(
    Schema.Literals(["tasks", "skills", "memory", "chat", "search", "health"]),
  ),
  toolPrefix: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/))),
  atomicClaim: Schema.optionalKey(Schema.Boolean),
}).check(
  Schema.makeFilter(
    (m) =>
      !m.capabilities.includes("tasks") ||
      m.atomicClaim !== undefined ||
      "Task providers must declare atomicClaim.",
  ),
);
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const decodeManifest = Schema.decodeUnknownSync(manifestSchema);
const installation = Schema.Struct({
  manifest: manifestSchema,
  endpoint: Schema.String,
  token: Schema.String,
});
type Installation = typeof installation.Type;
const installations = Schema.fromJsonString(Schema.Array(installation));
const decodeInstalled = Schema.decodeUnknownSync(installations);
const encodeInstalled = Schema.encodeSync(installations);
const fetchManifest = (url: string) =>
  fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
const failure = (detail: string) => new TaskLeaseError({ reason: "failed", detail });
const isTaskError = Schema.is(TaskLeaseError);
const storeFailure = () => failure("Could not access the plugin settings.");
const unreadable = () =>
  failure("Could not read plugin.json. Check the endpoint and manifest URL.");
const key = (id: PluginTarget) =>
  typeof id !== "string"
    ? "solo-plugins-default"
    : "solo-plugins-" + NodeCrypto.createHash("sha256").update(id).digest("hex");
const lock = Semaphore.makeUnsafe(1);

function pluginUrl(input: string) {
  const url = new URL(input);
  if (
    !parseBanneretRelayAddress(url.origin).ok ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    throw new Error("Use HTTPS or loopback HTTP without credentials, query or fragment.");
  return url;
}

const secretStore = Effect.serviceOption(Secrets.ServerSecretStore).pipe(
  Effect.flatMap(Option.match({ onNone: () => Secrets.make, onSome: Effect.succeed })),
);
const readInstalled = Effect.fn("SoloPlugins.read")(function* (id: PluginTarget) {
  const secret = yield* (yield* secretStore).get(key(id));
  if (Option.isNone(secret)) return [];
  return yield* Effect.try({
    try: () => decodeInstalled(new TextDecoder().decode(secret.value)),
    catch: storeFailure,
  });
}, Effect.mapError(storeFailure));

/** The installed plugins a thread may use: those whose contract version this Hub still accepts. */
export const readPlugins = Effect.fn("SoloPlugins.usable")(function* (id: PluginTarget) {
  const installed = yield* readInstalled(id);
  const today = yield* currentDate;
  return installed.filter((p) => !checkSaved(p.manifest.contractVersion, today).refused);
});

const checkWorkspace = Effect.fn("SoloPlugins.workspace")(
  function* (workspaceId: PluginTarget) {
    if (typeof workspaceId !== "string" && workspaceId?.kind === "default") return;
    const workspaces = yield* readForMemory;
    if (!workspaces.some((w) => w.id === workspaceId && w.kind === "solo" && !w.deleted))
      return yield* failure("Select a Solo workspace.");
  },
  Effect.mapError((e) => (isTaskError(e) ? e : storeFailure())),
);

/** What the list says about a saved plugin's contract version: nothing while it is current. */
export function versionNotice(
  declared: number | undefined,
  today: string,
  versions?: typeof PLUGIN_CONTRACT_VERSIONS,
) {
  const { refused, warning, removalDate } = checkSaved(declared, today, versions);
  if (refused) return { warning: refused, versionStatus: "refused" as const };
  return warning && removalDate
    ? { warning, versionStatus: "retiring" as const, worksUntil: removalDate }
    : {};
}

/** Lists refused plugins too, with the reason as the warning, so they can be removed. */
const summary = (items: ReadonlyArray<Installation>, today: string) =>
  items.map(({ manifest, endpoint }) => ({
    ...manifest,
    endpoint,
    ...versionNotice(manifest.contractVersion, today),
  }));
const checkPluginFeature = Effect.fn("SoloPlugins.feature")(function* (id: PluginTarget) {
  if (!(yield* featureEnabled("plugins", undefined, typeof id === "string" ? id : undefined)))
    return yield* new TaskLeaseError({
      reason: "feature_unavailable",
      detail: "Plugins are off in this workspace.",
    });
});

// One inexpensive signal for live providers. Only successful local edits need a fresh lookup.
let revision = 0;
export const soloPluginRevision = () => revision;

const change = (
  id: PluginTarget,
  update: (items: ReadonlyArray<Installation>) => ReadonlyArray<Installation> | TaskLeaseError,
) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      yield* checkPluginFeature(id);
      yield* checkWorkspace(id);
      const current = yield* readInstalled(id);
      const next = update(current);
      if ("_tag" in next) return yield* next;
      const store = yield* secretStore;
      if (next.length) yield* store.set(key(id), new TextEncoder().encode(encodeInstalled(next)));
      else yield* store.remove(key(id));
      revision += 1;
      return summary(next, yield* currentDate);
    }).pipe(Effect.mapError((e) => (isTaskError(e) ? e : storeFailure()))),
  );

type PluginLink = { workspaceId: PluginTarget; endpoint: string; manifestUrl?: string | undefined };
const encodeReview = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Tuple([Schema.String, Schema.String, Schema.String, manifestSchema]),
  ),
);
const inspectPlugin = Effect.fn("SoloPlugins.inspect")(function* (input: PluginLink) {
  yield* checkPluginFeature(input.workspaceId);
  yield* checkWorkspace(input.workspaceId);
  const { endpoint, manifestUrl } = yield* Effect.try({
    try: () => {
      const endpoint = pluginUrl(input.endpoint);
      const manifest = pluginUrl(input.manifestUrl || new URL("plugin.json", endpoint).href);
      return { endpoint: endpoint.href, manifestUrl: manifest.href };
    },
    catch: () => failure("Check the plugin and manifest links. Use HTTPS or a local server."),
  });
  const bytes = yield* Effect.tryPromise({
    try: async () => {
      const response = await fetchManifest(manifestUrl);
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404)
          throw failure(
            "Manifest not found. Check the plugin link or enter the provider’s custom manifest URL.",
          );
        if (response.status >= 500)
          throw failure("The plugin server is unavailable. Try again later.");
        throw failure(
          "Could not download the manifest (HTTP " +
            response.status +
            "). Ask the provider for a public manifest link.",
        );
      }
      return readCapped(response, 65536);
    },
    catch: (error) =>
      isTaskError(error)
        ? error
        : failure(
            "Could not reach the plugin server. Check the address and connection, then try again.",
          ),
  });
  if (!bytes)
    return yield* failure(
      "The plugin manifest exceeds 64 KiB. Ask the provider for a smaller manifest.",
    );
  const json = yield* Effect.try({
    try: () => decodeJson(new TextDecoder().decode(bytes)),
    catch: () =>
      failure(
        "The manifest is not valid JSON. Check that the link opens the raw plugin.json file.",
      ),
  });
  const declared = (json as { contractVersion?: unknown } | null)?.contractVersion;
  const { refused } = checkContractVersion(declared, yield* currentDate);
  if (refused)
    return yield* typeof declared === "number"
      ? new TaskLeaseError({ reason: "plugin_version", detail: refused })
      : failure(refused);
  const claims = json as { capabilities?: unknown; atomicClaim?: unknown };
  if (
    Array.isArray(claims.capabilities) &&
    claims.capabilities.includes("tasks") &&
    typeof claims.atomicClaim !== "boolean"
  )
    return yield* failure(
      "plugin.json lists tasks, so it also needs atomicClaim. The provider should set it to true only if two simultaneous claims of one task can never both succeed, and otherwise to false.",
    );
  const manifest = yield* Effect.try({ try: () => decodeManifest(json), catch: unreadable });
  // Checked here, not in the schema, so a plugin saved earlier still loads.
  if (manifest.source.toLowerCase().startsWith("co-"))
    return yield* failure(
      "A plugin's source cannot start with co-. That prefix is for company servers.",
    );

  const reviewed = yield* encodeReview([
    key(input.workspaceId),
    endpoint,
    manifestUrl,
    manifest,
  ]).pipe(Effect.mapError(unreadable));
  const reviewId = NodeCrypto.createHash("sha256").update(reviewed).digest("hex");
  return { endpoint, manifest, manifestUrl, reviewId };
});

function conflict(items: ReadonlyArray<Installation>, manifest: Installation["manifest"]) {
  if (items.some((p) => p.manifest.source === manifest.source))
    return failure('The plugin "' + manifest.source + '" is already installed in this workspace.');
  for (const item of items) {
    const overlap = item.manifest.capabilities.find((c) => manifest.capabilities.includes(c));
    if (overlap)
      return failure(
        'The plugin "' +
          item.manifest.source +
          '" already provides ' +
          overlap +
          ". Remove it first if you want to switch providers.",
      );
  }

  return null;
}

export const pluginHandlers = {
  "plugins.list": Effect.fn("SoloPlugins.list")(function* ({
    workspaceId,
  }: {
    workspaceId: PluginTarget;
  }) {
    yield* checkPluginFeature(workspaceId);
    yield* checkWorkspace(workspaceId);
    return summary(yield* readInstalled(workspaceId), yield* currentDate);
  }),
  "plugins.preview": Effect.fn("SoloPlugins.preview")(function* (input: PluginLink) {
    const { manifest, endpoint, manifestUrl, reviewId } = yield* inspectPlugin(input);
    const problem = conflict(yield* readInstalled(input.workspaceId), manifest);
    if (problem) return yield* problem;
    return {
      ...manifest,
      endpoint,
      manifestUrl,
      reviewId,
      ...versionNotice(manifest.contractVersion, yield* currentDate),
    };
  }),
  "plugins.add": Effect.fn("SoloPlugins.add")(function* (
    input: PluginLink & {
      token: Redacted.Redacted<string>;
      reviewId?: string | undefined;
    },
  ) {
    const { manifest, endpoint, reviewId } = yield* inspectPlugin(input);
    if (input.reviewId !== undefined && input.reviewId !== reviewId)
      return yield* failure("Plugin details changed. Review the plugin again before installing.");
    const token = Redacted.value(input.token);
    if ((manifest.auth === "per-user-token" && !token) || /[\r\n]/.test(token))
      return yield* failure("Enter a valid plugin token.");
    return yield* change(input.workspaceId, (items) => {
      const problem = conflict(items, manifest);
      if (problem) return problem;
      return [...items, { endpoint, manifest, token }];
    });
  }),
  "plugins.remove": ({ workspaceId, source }: { workspaceId: PluginTarget; source: string }) =>
    change(workspaceId, (items) => items.filter((p) => p.manifest.source !== source)),
};
