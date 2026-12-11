// @effect-diagnostics nodeBuiltinImport:off - bounded reads of a project's instruction files.
// Banneret Hub: the second way to bring a provider to AGENTS.md, for a session its setting cannot
// reach: the files' text with the session's first message, through a hook the Hub adds to that
// session. Nothing is written to the machine
// (docs/hub/map/skills-and-instructions.md#reaching-a-provider-that-does-not-read-agentsmd).
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { HookCallback, Options } from "@anthropic-ai/claude-agent-sdk";

// By path, and only the data: the server executable cannot load zod.
import claude from "../../../../../packages/banneret-plugin-kit/src/providerProfile/profiles/claudeAgent.json" with { type: "json" };
import { pointerNote, sharedFiles } from "./pointerNote.ts";

const run = NodeUtil.promisify(NodeChildProcess.execFile);
const { instructions, hooks } = claude;
const limit = hooks.contextLimit.value.amount;

const number = (version: string) =>
  /(\d+)\.(\d+)\.(\d+)/
    .exec(version)
    ?.slice(1)
    .reduce((total, part) => total * 100_000 + Number(part), 0);

const versions = new Map<string, Promise<boolean>>();

/** Whether this executable is too old for the setting. A version that cannot be told is not. */
function tooOld(executable: string, env: Options["env"]) {
  return NodeFSP.stat(executable)
    .then((stat) => `${executable}:${stat.mtimeMs}`)
    .catch(() => executable)
    .then((key) => {
      let answer = versions.get(key);
      if (!answer) {
        answer = run(executable, ["--version"], { env, timeout: 10_000 }).then(
          ({ stdout }) =>
            (number(stdout) ?? Number.POSITIVE_INFINITY) <
            number(instructions.hubSessionSettingsSince.value)!,
          () => {
            versions.delete(key);
            return false;
          },
        );
        versions.set(key, answer);
      }
      return answer;
    });
}

const read = (path: string) => NodeFSP.readFile(path, "utf8").catch(() => null);

/** The provider's own instruction files in these folders, with their text. */
async function ownFiles(folders: ReadonlyArray<string>) {
  const found = await Promise.all(
    folders.flatMap((folder) =>
      instructions.project.names.value.names.map(async (name) => ({
        folder,
        text: await read(NodePath.join(folder, name)),
      })),
    ),
  );
  return found.filter((file): file is { folder: string; text: string } => file.text !== null);
}

const imports = /^@(?:\.{1,2}\/)*AGENTS\.md\s*$/m;

/**
 * The AGENTS.md files a session without the setting would miss, as text to add. An old version reads
 * none of them. A newer one reads them only when no file of its own is on the way to the folder.
 */
export async function missedInstructions(cwd: string, old: boolean) {
  const shared = await sharedFiles(cwd);
  if (!shared.length) return undefined;
  const folders: string[] = [NodePath.resolve(cwd)];
  while (folders.at(-1) !== NodePath.dirname(shared[0]!.path)) {
    const parent = NodePath.dirname(folders.at(-1)!);
    if (parent === folders.at(-1)) break;
    folders.push(parent);
  }
  const own = await ownFiles(folders);
  if (!old && !own.length) return undefined;
  const root = await NodeFSP.realpath(NodePath.dirname(shared[0]!.path));
  const missed: Array<{ path: string; text: string }> = [];
  let size = 0;
  for (const { path, bytes } of shared) {
    // One of its own files already brings it in.
    if (own.some((file) => file.folder === NodePath.dirname(path) && imports.test(file.text)))
      continue;
    // A link that leads out of the project could hand over any file on the machine.
    const real = await NodeFSP.realpath(path).catch(() => null);
    if (!real || NodePath.relative(root, real).startsWith("..")) continue;
    size += bytes;
    // Past the limit the text is not needed, only the names.
    missed.push({ path, text: size > limit * 4 ? "" : ((await read(real))?.trim() ?? "") });
  }
  if (!missed.length) return undefined;
  const whole = [
    "<project_instructions>",
    "This project keeps its instructions in AGENTS.md. Follow the files below. A folder under the working folder can hold its own AGENTS.md: read it before you work there.",
    ...missed.map(
      ({ path, text }) =>
        `<instruction_file path=${JSON.stringify(path)}>\n${text}\n</instruction_file>`,
    ),
    "</project_instructions>",
  ].join("\n\n");
  return size <= limit && whole.length <= limit
    ? whole
    : pointerNote(missed.map(({ path }) => path));
}

/** Whether a settings file the person wrote already says which instruction files to read. */
async function decided(settingsFile: string, cwd: string, env: Options["env"]) {
  const home =
    env?.[instructions.homeFolder.value.env] ?? NodePath.join(env?.HOME ?? "", ".claude");
  const texts = await Promise.all(
    [NodePath.resolve(cwd, settingsFile), NodePath.join(home, "settings.json")].map(read),
  );
  return texts.some((text) => text?.includes('"instructionFiles"'));
}

/**
 * The hook for a session the setting cannot reach, or undefined when it reaches it. A resumed
 * session still holds what its first message got, so it gets nothing again.
 */
export async function sessionHook(options: Options): Promise<HookCallback | undefined> {
  const { cwd, settings, resume, pathToClaudeCodeExecutable: executable, env } = options;
  if (!cwd || resume !== undefined) return undefined;
  const old = executable !== undefined && (await tooOld(executable, env));
  // A settings file named in the launch arguments cannot take the setting.
  if (!old && (typeof settings !== "string" || (await decided(settings, cwd, env))))
    return undefined;
  let sent = false;
  return async () => {
    if (sent) return {};
    sent = true;
    const text = await missedInstructions(cwd, old);
    return text
      ? { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } }
      : {};
  };
}
