// Banneret Hub: the wording of "What this chat follows". It names no provider: the server sends the
// provider's name from its profile.
import type { ChatFollows, ChatInstructionCheck, ChatInstructionFile } from "@t3tools/contracts";
import { formatBytes } from "../lib/formatBytes";
import { boxLabel } from "./memoryChip/logic";

const LEVEL_LABELS: Record<ChatInstructionFile["level"], string> = {
  managed: "Organization",
  user: "Personal",
  project: "Project",
  subdirectory: "Folder",
};
export const levelLabel = (level: ChatInstructionFile["level"]) => LEVEL_LABELS[level];

export function fileStateLabel(file: ChatInstructionFile): string {
  switch (file.state) {
    case "loaded":
      return `Read · ${formatBytes(file.bytes)}`;
    case "cut":
      return file.loadedBytes === undefined
        ? `Only its start is read · ${formatBytes(file.bytes)}`
        : `Only the first ${formatBytes(file.loadedBytes)} of ${formatBytes(file.bytes)} is read`;
    case "skipped":
      return `Not read: over the size limit · ${formatBytes(file.bytes)}`;
    case "empty":
      return "Empty";
    case "onDemand":
      return `Read only when a matching file is used · ${formatBytes(file.bytes)}`;
    case "notLoaded":
      return `Not read from this chat's folder · ${formatBytes(file.bytes)}`;
    case "unknown":
      return `Not known whether it is read · ${formatBytes(file.bytes)}`;
  }
}

const CHECK_TITLES: Record<ChatInstructionCheck["kind"], string> = {
  providerOnlyText: "Text meant for one agent",
  overLimit: "Over the size limit",
  notLoaded: "A file that is not read",
  differ: "Two files that differ",
  remote: "A web address the Hub does not fetch",
};
export const checkTitle = (kind: ChatInstructionCheck["kind"]) => CHECK_TITLES[kind];

/** The levels the provider's profile cannot answer for, which is not the same as having no files. */
export function unknownLevelsLine(follows: ChatFollows): string | null {
  if (follows.unknownLevels.length === 0) return null;
  const levels = follows.unknownLevels.map((level) => levelLabel(level).toLowerCase());
  return `Not known for ${follows.provider.name}: which ${levels.join(", ")} files it reads.`;
}

export function providerMemoryLine({ memory, provider }: ChatFollows): string {
  switch (memory.providerMemory) {
    case "asConfigured":
      return `${provider.name}'s own memory is as you set it.`;
    case "offRequested":
      return `The Hub asked ${provider.name} to keep its own memory off.`;
    case "unknown":
      return `Not known whether ${provider.name}'s own memory is on.`;
  }
}

export const boxList = (boxes: ReadonlyArray<string>) => boxes.map(boxLabel).join(", ");

type CompanyTool = NonNullable<ChatFollows["company"]>["tools"][number];

const TOOL_VALUES: Record<CompanyTool["value"], string> = {
  auto: "Allowed",
  ask: "Asks first",
  off: "Off",
};
export const companyToolLine = (tool: CompanyTool) =>
  `${tool.id}: ${TOOL_VALUES[tool.value]}${tool.locked ? " · Locked" : ""}`;
