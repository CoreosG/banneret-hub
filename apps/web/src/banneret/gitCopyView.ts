// Banneret Hub: what the Git memory copy row shows, from what this machine's Hub reports.
import { MEMORY_SYNCED, type MemoryGitKeyView } from "@t3tools/contracts";

import type { GitCopyState } from "./MemoryRepoEncryption";

/** `url` is the saved address: what is typed changes nothing until it is saved. */
export function gitCopyState(
  url: string,
  key: Pick<MemoryGitKeyView, "state" | "stopped">,
): GitCopyState {
  if (!url) return "empty";
  if (key.stopped) return key.stopped;
  return key.state === "on" ? "encrypted" : key.state === "locked" ? "locked" : "plain";
}

/** The last sync's answer, when it is not success and the row does not already say it. */
export const gitCopyProblem = (row: GitCopyState, status: string) =>
  (row === "plain" || row === "encrypted") && status !== MEMORY_SYNCED ? status : "";

/** The address as a person reads it: no scheme, sign-in or ".git". */
export const repositoryName = (url: string) =>
  url
    .trim()
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/^[^@/]*@/, "")
    .replace(/:(?!\d)/, "/")
    .replace(/(\.git)?\/*$/, "");
