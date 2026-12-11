// @effect-diagnostics nodeBuiltinImport:off - joins provider paths outside any Effect.
// Banneret Hub: which file each provider gets so it follows the shared AGENTS.md. Decided from the
// provider's profile alone (docs/hub/prd/PRD-MEM-canonical-instructions-and-shim.md#shim-spec).
import * as NodePath from "node:path";
// By path, and only the data: the server executable cannot load zod.
import { builtInProfileData } from "../../../../../packages/banneret-plugin-kit/src/providerProfile/builtIn.ts";

export interface Target {
  /** The provider's short name, as the screen says it. */
  readonly agent: string;
  /** What marks an instruction as this provider's own. */
  readonly words: ReadonlyArray<string>;
  /** `pointer`: its file imports the shared one. `copy`: it cannot import, so it gets a copy. */
  readonly mode: "pointer" | "copy";
  /** Its personal instructions file. */
  readonly file: string;
  /** Where lines only for it go; a copy keeps them in its own file. */
  readonly rules?: string;
  /** Files that, with text in them, are read instead of `file`. */
  readonly overrides: ReadonlyArray<string>;
}

export interface Unsupported {
  readonly agent: string;
  /** `no_file`: it reads no personal file. `unknown`: its profile does not know enough. */
  readonly reason: "no_file" | "unknown";
}

const known = <T>(fact: { value: T } | { unknown: string }) =>
  "value" in fact ? fact.value : undefined;

/**
 * `providerHome` is the provider's folder when it was moved: undefined keeps the profile's, null
 * means it cannot be told. Undefined for a provider the Hub has no profile of.
 */
export function targetFor(
  driver: string,
  home: string,
  providerHome: string | null | undefined,
): Target | Unsupported | undefined {
  const profile = builtInProfileData.find(({ id }) => id === driver);
  if (!profile) return undefined;
  const { instructions, name } = profile;
  const agent = name.split(" ")[0]!;
  const user = known(instructions.user);
  if (user === null) return { agent, reason: "no_file" };
  const homeFolder = known(instructions.homeFolder);
  const imports = known(instructions.imports);
  if (!user || !homeFolder || imports === undefined || providerHome === null)
    return { agent, reason: "unknown" };
  const standardHome = NodePath.join(home, homeFolder.path.slice(2));
  const folder = providerHome ? NodePath.resolve(providerHome) : standardHome;
  const words = [agent, NodePath.basename(homeFolder.path), ...(instructions.ownTerms ?? [])];
  if (imports === null) {
    const at = user.names.indexOf("AGENTS.md");
    if (at < 0) return { agent, reason: "unknown" };
    return {
      agent,
      words,
      mode: "copy",
      file: NodePath.join(folder, "AGENTS.md"),
      overrides: user.names.slice(0, at).map((file) => NodePath.join(folder, file)),
    };
  }
  const rules = known(instructions.rules)?.folders.find(({ level }) => level === "user")?.path;
  // Without a folder of its own rules there is nowhere to put the provider's own lines.
  if (!rules) return { agent, reason: "unknown" };
  const inHome = rules.startsWith(`${homeFolder.path}/`);
  return {
    agent,
    words,
    mode: "pointer",
    file: NodePath.join(folder, user.names[0]!),
    rules: NodePath.join(
      inHome
        ? NodePath.join(folder, rules.slice(homeFolder.path.length + 1))
        : NodePath.join(home, rules.slice(2)),
      "banneret-only.md",
    ),
    overrides: [],
  };
}
