/**
 * A local setup translation adapter (docs/banneret/plugins.md, Setup translation): a process on the
 * person's machine that proposes how one agent setup item reads in another provider's format. It gets
 * no file access; the Hub previews and applies whatever it proposes.
 *
 * No zod here: the Hub server bundles this file, and its single executable cannot load it.
 */

/** The contract versions of an adapter manifest this build accepts. */
export const setupAdapterContract = { lowest: 1, highest: 1 } as const;

const itemKinds = ["skill", "prompt", "server", "hook"] as const;

/** Where a provider keeps its setup, as folders relative to the home or project folder. */
export interface SetupFolders {
  readonly skills?: string;
  readonly prompts?: string;
}

// Folders of the providers the Hub syncs itself, and ones no adapter may write into.
const takenFolders = [".agents", ".banneret", ".claude", ".codex", ".cursor", ".git", ".t3"];

export interface SetupTranslation {
  readonly provider: string;
  readonly providerVersions: ReadonlyArray<string>;
  /** The item kinds this adapter maps. The Hub sends and accepts no other. */
  readonly items: ReadonlyArray<(typeof itemKinds)[number]>;
  readonly port: number;
  /** Read only for a provider the Hub has no profile for. */
  readonly paths: { readonly personal?: SetupFolders; readonly project?: SetupFolders };
}

const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isItemKind = (value: unknown): value is (typeof itemKinds)[number] =>
  itemKinds.some((kind) => kind === value);
const isListOf = <T>(value: unknown, is: (entry: unknown) => entry is T): value is T[] =>
  Array.isArray(value) && value.length > 0 && value.every(is);
const isIntegerIn = (value: unknown, lowest: number, highest: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= lowest && (value as number) <= highest;
/** A folder inside the provider's own dot folder, such as `.example/skills`. */
const isFolder = (value: unknown) => {
  const parts = typeof value === "string" ? value.split("/") : [];
  return (
    parts.length >= 2 &&
    parts.length <= 4 &&
    parts[0]!.startsWith(".") &&
    parts.every((part) => /^\.?[\w-]([\w.-]*[\w-])?$/.test(part)) &&
    !takenFolders.includes(parts[0]!.toLowerCase())
  );
};
const isScope = (value: unknown) =>
  value === undefined ||
  Object.entries(fields(value)).every(
    ([key, folder]) => (key === "skills" || key === "prompts") && isFolder(folder),
  );

/** The setup translation an adapter manifest declares, or null when the manifest is invalid. */
export function readSetupTranslation(manifest: unknown): SetupTranslation | null {
  const { source, description, capabilities, contractVersion, setupTranslation } = fields(manifest);
  const { provider, providerVersions, items, port, paths = {} } = fields(setupTranslation);
  const { personal, project } = fields(paths);
  // Translation only: an adapter is never also a tool source.
  const translationOnly =
    Array.isArray(capabilities) &&
    capabilities.length === 1 &&
    capabilities[0] === "setupTranslation";
  if (
    typeof source !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(source) ||
    !isText(description) ||
    !translationOnly ||
    !isIntegerIn(contractVersion, 1, Number.MAX_SAFE_INTEGER) ||
    !isText(provider) ||
    !isListOf(providerVersions, isText) ||
    !isListOf(items, isItemKind) ||
    !isIntegerIn(port, 1024, 65535) ||
    !isScope(personal) ||
    !isScope(project)
  )
    return null;
  return { provider, providerVersions, items, port, paths: paths as SetupTranslation["paths"] };
}
