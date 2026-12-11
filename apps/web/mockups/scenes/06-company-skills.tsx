import { setupSyncMethod } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import {
  CompanySkillsOff,
  CompanySkillsOn,
  CompanySkillsPreview,
  type InstalledSkill,
  InstalledCompanySkills,
  type SkillChange,
  SkillDriftCard,
  SkillsDownloadRefused,
  type SkillsInstallState,
  TurnOffCompanySkillsDialog,
} from "~/banneret/setupSync/CompanySkills";
import { answerRpc } from "../../test/fakeEnvironment";
import { joinCompany } from "../company";
import { Inject, settingsSection } from "../Inject";
import { noop } from "../noop";
import type { Scene } from "../scene";

const VERSION = "a41f9c2e7b0d4c93815f6a2d90bb41e3c7a5d812";
const CHANGES: ReadonlyArray<SkillChange> = [
  { skill: "release-checklist", agent: "Claude Code", action: "add" },
  { skill: "release-checklist", agent: "Codex", action: "add" },
  { skill: "review-guide", agent: "Claude Code", action: "replace", note: "Yours is saved first" },
  { skill: "review-guide", agent: "Cursor", action: "add" },
  {
    skill: "deploy-helper",
    agent: "Claude Code",
    action: "skip",
    note: "It asks for tool access of its own",
  },
  {
    skill: "old-style-guide",
    agent: "Codex",
    action: "skip",
    note: "This file is protected by your project",
  },
];

const installed = (kept: boolean): ReadonlyArray<InstalledSkill> => [
  { skill: "review-guide", agents: "Claude Code, Cursor", status: kept ? "keeping" : "inSync" },
  { skill: "release-checklist", agents: "Claude Code, Codex", status: "inSync" },
  {
    skill: "deploy-helper",
    agents: "Claude Code",
    status: "skipped",
    reason: "It asks for tool access of its own.",
  },
];

const ON: Record<string, SkillsInstallState> = {
  on: "inSync",
  turnOff: "inSync",
  waiting: "updating",
  badDownload: "behind",
  drift: "drift",
  kept: "kept",
};

function Sections({ state }: { readonly state: string }) {
  if (state === "off" || state === "unavailable")
    return <CompanySkillsOff offered={state === "off"} onPreview={noop} />;
  if (state === "preview" || state === "stale")
    return (
      <CompanySkillsPreview
        company="Northstar"
        changes={CHANGES}
        stale={state === "stale"}
        onCancel={noop}
        onTurnOn={noop}
        onPreviewAgain={noop}
      />
    );
  return (
    <>
      {state === "badDownload" ? <SkillsDownloadRefused /> : null}
      {state === "drift" ? (
        <SkillDriftCard
          skill="review-guide"
          agent="Claude Code"
          diff={[
            "  ## Before you approve",
            "- Skim the diff.",
            "+ Read the whole diff.",
            "+ Check that tests cover the change.",
          ]}
          onTakeLatest={noop}
          onKeepMine={noop}
        />
      ) : null}
      <CompanySkillsOn company="Northstar" state={ON[state]!} version={VERSION} onTurnOff={noop} />
      {state === "drift" ? null : (
        <InstalledCompanySkills skills={installed(state === "kept")} onCompare={noop} />
      )}
    </>
  );
}

function Layer({ state }: { readonly state: string }) {
  return (
    <>
      <Inject anchor={() => settingsSection("Global setup")} place="before">
        <Sections state={state} />
      </Inject>
      {state === "turnOff" ? (
        <TurnOffCompanySkillsDialog open onOpenChange={noop} onConfirm={noop} />
      ) : null}
    </>
  );
}

const scene: Scene = {
  path: () => "/settings/agent-setup-sync",
  setup: () => {
    joinCompany({ admin: true });
    answerRpc(setupSyncMethod, () =>
      Effect.succeed({
        enabled: false,
        supported: true,
        instructions: [],
        batchMinutes: 5,
        status: "synced",
        deadline: null,
        preview: null,
        conflicts: [],
        hooks: [],
        skips: [],
        outcomes: [],
        canUndo: false,
      }),
    );
  },
  Layer,
};
export default scene;
