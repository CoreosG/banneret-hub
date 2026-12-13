// oxlint-disable effecttsgo/node-builtin-import -- bounded, read-only access to instruction files.
// Banneret Hub: the instruction files the Hub sends itself, for a provider whose session reads none in a
// company workspace (docs/hub/map/skills-and-instructions.md#what-this-chat-follows). Which files, and
// how much of each, is what "What this chat follows" lists as read.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { instructionChain, type ChainInput } from "./instructionChain.ts";

async function start(path: string, length: number) {
  const file = await NodeFSP.open(path, "r").catch(() => null);
  if (!file) return "";
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, 0);
    // A cut can split a character; its replacement mark is dropped.
    return buffer.toString("utf8", 0, bytesRead).replace(/�+$/, "");
  } catch {
    return "";
  } finally {
    await file.close();
  }
}

/**
 * The text to add to the chat's instructions, or undefined when there is no file to send.
 * `startFolderOnly` leaves out every file above or beside the chat's folder, as a persona needs.
 */
export async function sentInstructions(
  input: Omit<ChainInput, "company"> & { readonly startFolderOnly?: boolean },
) {
  const { startFolderOnly, ...chain } = input;
  const { files } = await instructionChain({ ...chain, company: true });
  const sent = new Set<string>();
  const blocks: string[] = [];
  for (const file of files) {
    if (file.state !== "loaded" && file.state !== "cut") continue;
    if (startFolderOnly) {
      const within = NodePath.relative(input.startFolder ?? "", file.path);
      if (within.startsWith("..") || NodePath.isAbsolute(within)) continue;
    }
    const text = (await start(file.path, file.loadedBytes ?? file.bytes)).trim();
    // The same text twice, as with a CLAUDE.md that links to AGENTS.md, is sent once.
    if (!text || sent.has(text)) continue;
    sent.add(text);
    const cut =
      file.state === "cut"
        ? `\n\n(Cut after ${file.loadedBytes} bytes. Read the file for the rest.)`
        : "";
    blocks.push(
      `<instruction_file path=${JSON.stringify(file.path)}>\n${text}${cut}\n</instruction_file>`,
    );
  }
  if (blocks.length === 0) return undefined;
  return [
    "<project_instructions>",
    "Follow the instruction files below. A folder under the working folder can hold its own AGENTS.md or CLAUDE.md: read it before you work there.",
    ...blocks,
    "</project_instructions>",
  ].join("\n\n");
}
