// Banneret Hub: what the company skills section shows, from the machine's answer.
import type { ServedSkillFile, ServedSkillsView, SetupSyncProvider } from "@t3tools/contracts";

import type { InstalledSkill, SkillChange, SkillsInstallState } from "./CompanySkills";

export const agentName: Record<SetupSyncProvider, string> = {
  claudeCode: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
};

const SKIPPED: Record<NonNullable<ServedSkillFile["reason"]>, string> = {
  needs_approval: "It asks for tool access of its own",
  unsafe: "It looks like it holds a secret",
  protected: "This file is protected by your project",
};

/** The rows of a preview: what turning it on would do to each file. */
export function previewChanges(view: ServedSkillsView): ReadonlyArray<SkillChange> {
  return view.files.map((file) => {
    const row = { skill: file.skill, agent: agentName[file.provider] };
    if (file.status === "install") return { ...row, action: "add" };
    if (file.status === "replace")
      return { ...row, action: "replace", note: "Yours is saved first" };
    if (file.status === "update") return { ...row, action: "replace" };
    if (file.status === "skipped")
      return { ...row, action: "skip", note: SKIPPED[file.reason ?? "protected"] };
    return { ...row, action: "skip", note: "Yours stays" };
  });
}

/** The files the person agrees to have replaced by turning it on from this preview. */
export const replacedPaths = (view: ServedSkillsView) =>
  view.files.filter((file) => file.status === "replace").map((file) => file.path);

/** Edited here, and not yet decided about. */
export const driftedFiles = (view: ServedSkillsView) =>
  view.files.filter((file) => file.status === "changed" && !file.kept);

export function installState(view: ServedSkillsView): SkillsInstallState {
  if (view.rejected) return "behind";
  if (driftedFiles(view).length > 0) return "drift";
  if (view.files.some((file) => ["install", "update", "remove"].includes(file.status)))
    return "updating";
  return view.files.some((file) => file.kept) ? "kept" : "inSync";
}

/** The version to name beside the state: the older one while the newer could not be taken. */
export const shownVersion = (view: ServedSkillsView) =>
  (installState(view) === "behind" ? (view.installedSha ?? view.offeredSha) : view.offeredSha) ??
  "";

/** One row per skill that is on this computer in some form, with the agents that have it. */
export function installedSkills(view: ServedSkillsView): ReadonlyArray<InstalledSkill> {
  const rank = { inSync: 0, skipped: 1, keeping: 2 } as const;
  const skills = new Map<
    string,
    { agents: Set<string>; status: InstalledSkill["status"]; reason?: string }
  >();
  const add = (
    skill: string,
    provider: SetupSyncProvider,
    status: InstalledSkill["status"],
    reason?: string,
  ) => {
    const found = skills.get(skill) ?? { agents: new Set<string>(), status: "inSync" };
    found.agents.add(agentName[provider]);
    if (rank[status] > rank[found.status]) found.status = status;
    if (reason) found.reason = reason;
    skills.set(skill, found);
  };
  for (const file of view.current) add(file.skill, file.provider, "inSync");
  for (const file of view.files) {
    if (file.status === "skipped")
      add(file.skill, file.provider, "skipped", `${SKIPPED[file.reason ?? "protected"]}.`);
    else if (file.kept) add(file.skill, file.provider, "keeping");
  }
  return [...skills]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([skill, { agents, status, reason }]) => ({
      skill,
      agents: [...agents].join(", "),
      status,
      ...(status === "skipped" && reason && { reason }),
    }));
}
