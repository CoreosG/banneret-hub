import { type ChatFollows, type ChatInstructionFile, ProviderDriverKind } from "@t3tools/contracts";
import { formatBytes } from "../lib/formatBytes";
import { expect, it } from "vite-plus/test";
import {
  companyToolLine,
  fileStateLabel,
  providerMemoryLine,
  unknownLevelsLine,
} from "./chatFollows.logic";

const file = (patch: Partial<ChatInstructionFile>): ChatInstructionFile => ({
  path: "/repo/AGENTS.md",
  level: "project",
  state: "loaded",
  bytes: 2048,
  ...patch,
});

const follows = (patch: Partial<ChatFollows> = {}): ChatFollows => ({
  provider: { driver: ProviderDriverKind.make("someDriver"), name: "Some Agent", profile: true },
  startFolder: "/repo",
  files: [],
  unknownLevels: [],
  checks: [],
  memory: { boxes: [], rules: [], omitted: 0, providerMemory: "unknown" },
  company: null,
  ...patch,
});

it("says how much of a cut file is read", () => {
  expect(fileStateLabel(file({ state: "cut", bytes: 4096, loadedBytes: 1024 }))).toBe(
    `Only the first ${formatBytes(1024)} of ${formatBytes(4096)} is read`,
  );
  expect(fileStateLabel(file({ state: "cut", bytes: 4096 }))).toBe(
    `Only its start is read · ${formatBytes(4096)}`,
  );
});

it("never calls a file read when the provider will not load it", () => {
  for (const state of ["skipped", "notLoaded", "unknown", "onDemand", "empty"] as const)
    expect(fileStateLabel(file({ state }))).not.toMatch(/^Read ·/);
});

it("names what a profile cannot answer, with the provider's own name", () => {
  expect(unknownLevelsLine(follows())).toBeNull();
  expect(unknownLevelsLine(follows({ unknownLevels: ["user", "subdirectory"] }))).toBe(
    "Not known for Some Agent: which personal, folder files it reads.",
  );
  expect(providerMemoryLine(follows())).toBe("Not known whether Some Agent's own memory is on.");
});

it("marks a locked company tool", () => {
  expect(companyToolLine({ id: "shell", value: "ask", locked: true })).toBe(
    "shell: Asks first · Locked",
  );
  expect(companyToolLine({ id: "shell", value: "off", locked: false })).toBe("shell: Off");
});
