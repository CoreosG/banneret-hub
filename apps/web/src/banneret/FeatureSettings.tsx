import { useOptionalSettingsScope } from "../components/settings/SettingsScopeContext";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";
import type { BanneretFeature, BanneretFeatureChoice, EnvironmentId } from "@t3tools/contracts";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { Switch } from "../components/ui/switch";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnrolmentView } from "./enrolmentStore";
import {
  useFeatureChoices,
  useFeatureProblems,
  saveFeature,
  setFeatureCommand,
  useActiveWorkspaceId,
} from "./featuresStore";
import { PauseRecovery, PauseSetting } from "./Pause";
import { useEnvironmentFeed, watchFeed } from "./relayFeedStore";
import { hasRelayPermission } from "./useEnterpriseFeed";
import { useWorkspaces } from "./workspacesStore";

const groups = [
  ["orchestrators", "Orchestrators", "Designate agents to coordinate work in this workspace."],
  ["memory", "Memory", "Keep notes and corrections for your agents."],
  [
    "agentSetupSync",
    "Agent setup sync",
    "Share selected agent settings between providers on this machine.",
  ],
  ["tasksAndLeases", "Tasks and leases", "Link, claim, and release work from your work tracker."],
  ["asks", "Asks", "Let agents send questions through workspace chat."],
  ["leaseTakeover", "Task takeovers", "Request to take over quiet task claims."],
  ["pause", "Pause", "Show controls to pause automatic work or stop running turns."],
  ["teamOffice", "Team office", "Open the team view and office."],
  ["today", "Today", "See what is happening in the workspace today."],
  ["pinnedChats", "Pinned chats", "Keep selected workspace chats in the sidebar."],
  [
    "providerIntegrations",
    "Provider integrations",
    "Connect to work trackers and other workspace services.",
  ],
  ["more", "More", "Control other workspace features."],
] as const;

const isEditable = (key: (typeof groups)[number][0]): key is BanneretFeature =>
  key === "orchestrators" ||
  key === "pause" ||
  key === "leaseTakeover" ||
  key === "today" ||
  key === "pinnedChats" ||
  key === "teamOffice";

export function FeatureSettings() {
  const primary = usePrimaryEnvironmentId();
  const scope = useOptionalSettingsScope();
  const environmentId = scope?.environment?.environmentId ?? primary;
  return (
    <SettingsPageContainer>
      {environmentId ? (
        <WorkspaceFeatures key={environmentId} environmentId={environmentId} />
      ) : (
        <p>Connect a machine to change workspace features.</p>
      )}
    </SettingsPageContainer>
  );
}

function WorkspaceFeatures({ environmentId }: { environmentId: EnvironmentId }) {
  const activeId = useActiveWorkspaceId();
  const workspaces = useWorkspaces();
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const selected = picked === undefined ? activeId : picked;
  const workspace = workspaces.find((entry) => entry.id === selected);
  const origin = workspace?.relay?.origin;
  const enrolment = useEnrolmentView(environmentId, origin ?? null);
  const feed = useEnvironmentFeed(origin ? { environmentId, relayOrigin: origin } : null);
  const joined = enrolment?.state === "configured";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read capabilities for the workspace being edited
  useEffect(() => {
    if (origin && joined) return watchFeed({ environmentId, relayOrigin: origin });
  }, [environmentId, origin, joined]);
  const writable = useAtomValue(setFeatureCommand.permissionAtom(environmentId));
  const choices = useFeatureChoices((state) => state[environmentId]);
  const problem = useFeatureProblems((state) => state[environmentId]);
  const [pending, setPending] = useState<BanneretFeature | null>(null);
  const [error, setError] = useState(false);
  const workspaceId = workspace?.id ?? null;

  function reason(key: BanneretFeature) {
    if (workspace && !origin) return "Choose Personal or a company workspace.";
    if (origin && enrolment?.state !== "configured")
      return "Join this workspace on this machine first.";
    switch (key) {
      case "orchestrators":
        return enrolment?.me?.admission === "outside" ? "Requires company membership." : null;
      case "pause":
        return null;
      case "leaseTakeover":
        return origin && feed.sectionsKnown && feed.leaseTakeover
          ? null
          : "Requires a workspace that allows task takeovers.";
      case "today":
        return !origin || (feed.sectionsKnown && !feed.sections.includes("today"))
          ? "Today needs a relay with a Today view."
          : null;
      case "pinnedChats":
        if (!origin || (feed.sectionsKnown && feed.chatFlags?.includes("channels") !== true))
          return "Requires team chat.";
        return feed.sectionsKnown && !feed.chatFlags?.includes("pins")
          ? "This relay does not offer chat pins."
          : null;
      case "teamOffice":
        return !origin ||
          (feed.sectionsKnown && !feed.sections.includes("team")) ||
          !hasRelayPermission(enrolment?.me, "hub.team")
          ? "Requires access to a company team view."
          : null;
    }
  }

  async function save(choice: BanneretFeatureChoice) {
    setPending(choice.feature);
    setError(false);
    const stored = await saveFeature(environmentId, choice).catch(() => false);
    setError(!stored);
    setPending(null);
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-semibold text-lg">Banneret features</h1>
        <label className="flex items-center gap-2 text-sm">
          Workspace
          <select
            className="min-w-0 max-w-48 rounded-md border bg-background px-2 py-1"
            value={workspaceId ?? ""}
            onChange={(event) => setPicked(event.target.value || null)}
          >
            <option value="">Personal</option>
            {workspaces.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          Could not save this feature setting.
        </p>
      )}
      <SettingsSection title="Workspace features">
        {groups.map(([key, title, description]) => {
          const editable = isEditable(key);
          const unavailable = editable ? reason(key) : "This switch is coming in a later update.";
          const checked =
            editable &&
            (choices?.find((choice) => choice.workspaceId === workspaceId && choice.feature === key)
              ?.enabled ??
              true);
          return (
            <div key={key} className="border-t first:border-t-0">
              <SettingsRow
                id={key === "pause" ? "automatic-work" : key}
                title={title}
                description={
                  unavailable ? (
                    <>
                      {description}
                      <br />
                      {unavailable}
                    </>
                  ) : (
                    description
                  )
                }
                control={
                  <Switch
                    aria-label={title}
                    aria-description={unavailable ?? undefined}
                    checked={!unavailable && checked}
                    disabled={
                      !!unavailable || !writable || choices === undefined || pending !== null
                    }
                    onCheckedChange={(enabled) => {
                      if (editable) void save({ workspaceId, feature: key, enabled });
                    }}
                  />
                }
              />
              {key === "pause" &&
                !unavailable &&
                (checked ? (
                  <details className="px-3 pb-2 text-sm">
                    <summary className="cursor-pointer text-muted-foreground">
                      Pause controls
                    </summary>
                    <PauseSetting id={environmentId} label="This machine" origin={origin} />
                  </details>
                ) : (
                  <PauseRecovery id={environmentId} origin={origin} />
                ))}
            </div>
          );
        })}
      </SettingsSection>
    </>
  );
}
