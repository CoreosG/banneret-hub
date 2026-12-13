// oxlint-disable effecttsgo/node-builtin-import -- Provider paths are resolved before the asynchronous filesystem boundary.
// Where each provider's setup files are, from its profile in the plugin kit. Setup sync names no
// provider folder of its own. A path a profile leaves unknown comes back as null, and the caller skips
// that part of the provider: it must never read null as a file that is missing, or a copy would delete
// the other providers' files.
import * as NodePath from "node:path";
import type { SetupSyncView } from "@t3tools/contracts";
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";
import type { ProviderProfile } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/schema.ts";
import type { Provider } from "./model.ts";

const profileIds: Record<Provider, string> = {
  claudeCode: "claudeAgent",
  codex: "codex",
  cursor: "cursor",
};

const known = <T>(fact: { value: T } | { unknown: string } | undefined) =>
  fact && "value" in fact ? fact.value : undefined;

const profileOf = (provider: Provider) =>
  builtInProfileData.find(({ id }) => id === profileIds[provider]);

type Location = { readonly level: string; readonly path: string };

/** A profile's `~/…` path is under the home folder, and any other one is in the project. */
function onDisk(path: string, home: string, project: string | null) {
  if (path.startsWith("~/")) return NodePath.join(home, path.slice(2));
  return project ? NodePath.join(project, path) : null;
}

/** The first location of a level, in the order the profile lists them. */
function first(
  locations: ReadonlyArray<Location> | undefined,
  level: "user" | "project" | "local",
  home: string,
  project: string | null,
  profile: ProviderProfile | undefined,
  ending = "",
) {
  const found = locations?.find((each) => each.level === level && each.path.endsWith(ending));
  if (!found) return null;
  // `$CODEX_HOME/…` means the folder's usual place: sync does not follow the variable that moves it.
  const folder = known(profile?.instructions.homeFolder);
  return onDisk(
    folder?.env ? found.path.replace(`$${folder.env}`, folder.path) : found.path,
    home,
    project,
  );
}

/** The folders and files sync writes for a provider: personal ones, or a project's. */
export function setupPaths(provider: Provider, home: string, project: string | null) {
  const profile = profileOf(provider);
  const level = project ? "project" : "user";
  const find = (locations: ReadonlyArray<Location> | undefined) =>
    first(locations, level, home, project, profile);
  const hooks = known(profile?.hooks.configFiles);
  return {
    skills: find(known(profile?.skills.locations)),
    prompts: find(known(profile?.commands?.locations)),
    servers: find(known(profile?.mcp.configs)),
    // In a project, a provider with a local file gets that one: the project file is the team's.
    hooks: first(
      hooks,
      project && hooks?.some((file) => file.level === "local") ? "local" : level,
      home,
      project,
      profile,
      ".json",
    ),
  };
}

/** The setting that makes a provider read AGENTS.md, when its profile names one. */
export function agentsSetting(provider: Provider) {
  return known(profileOf(provider)?.instructions.hubSessionSettings);
}

/** The person's own file that setting can be saved in. Null when there is no setting or no file. */
export function agentsSettingFile(provider: Provider, home: string) {
  const file = known(profileOf(provider)?.instructions.hubSessionSettingsFile);
  return file && agentsSetting(provider) ? onDisk(file, home, null) : null;
}

/** The settings file a team shares in a project: read for its restrictions and never written. */
export function sharedSettings(provider: Provider, home: string, project: string) {
  const profile = profileOf(provider);
  return first(known(profile?.hooks.configFiles), "project", home, project, profile, ".json");
}

/** The files that limit what the agent may do. Null when the profile does not know them. */
export function permissionFiles(provider: Provider, home: string, project: string | null) {
  const files = known(profileOf(provider)?.permissions?.files);
  if (!files) return null;
  return files.flatMap((file) =>
    file.level === "user" || (project && file.level === "project")
      ? (onDisk(file.path, home, project) ?? [])
      : [],
  );
}

const systems = { linux: "linux", darwin: "macos", win32: "windows" } as const;

/** The hooks file an organization installs. Null when the profile does not know it. */
export function managedHooksFile(provider: Provider, platform: keyof typeof systems) {
  return known(profileOf(provider)?.hooks.managedFiles)?.[systems[platform]] ?? null;
}

// A local or override file is there to differ from the shared one, so it is not compared with it.
const meantToDiffer = /\.(?:local|override)\.md$/;

type InstructionProvider = SetupSyncView["instructions"][number]["provider"];

// Instructions are compared for every provider, including those sync does not copy between.
const instructionProviders: Readonly<Record<string, InstructionProvider>> = {
  claudeAgent: "claudeCode",
  codex: "codex",
  cursor: "cursor",
  opencode: "opencode",
  antigravity: "antigravity",
};

/**
 * Every provider's instruction files that should say what the shared AGENTS.md says. A file two
 * providers read is listed once, for the first.
 */
export function instructionSources(home: string, project: string | null) {
  const canonical = NodePath.join(project ?? home, "AGENTS.md");
  const sources = new Map<string, InstructionProvider>();
  for (const { id, instructions } of builtInProfileData) {
    const provider = instructionProviders[id];
    if (!provider) continue;
    const folder = known(instructions.homeFolder);
    const files = project
      ? [
          ...(known(instructions.project.names)?.names ?? []),
          ...(known(instructions.project.alsoRead) ?? []).map(({ name }) => name),
        ].map((name) => onDisk(name, home, project))
      : (known(instructions.user)?.names ?? []).map((name) =>
          folder ? onDisk(`${folder.path}/${name}`, home, null) : null,
        );
    for (const path of files) {
      if (path && path !== canonical && !meantToDiffer.test(path) && !sources.has(path))
        sources.set(path, provider);
    }
  }
  return [...sources].map(([path, provider]) => [provider, path] as const);
}

/** The folder of a provider's rule files, under a project or the home folder. */
export function rulesFolder(provider: Provider, root: string) {
  const rules = known(profileOf(provider)?.instructions.rules);
  const folder = rules?.folders.find(({ level }) => level === "project");
  return folder ? NodePath.join(root, folder.path) : null;
}
