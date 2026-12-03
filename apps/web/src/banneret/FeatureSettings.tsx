import { useOptionalSettingsScope } from "../components/settings/SettingsScopeContext";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";
import {
  banneretFeatureDependencies,
  banneretFeatureEnabled,
  type BanneretFeature,
  type BanneretFeatureChoice,
  type EnvironmentId,
} from "@t3tools/contracts";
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

const details = {
  memory: [
    ["skills", "Skills", "Give agents the workspace's Banneret skills."],
    ["knowledgeSearch", "Knowledge search", "Search this workspace's knowledge sources."],
  ],
  tasksAndLeases: [
    ["boards", "Boards", "Browse the workspace's work on its boards."],
    ["maps", "Maps", "See how stages of work fit together."],
    ["handoffs", "Hand-offs", "Let agents pass work to one another."],
  ],
  asks: [
    ["reviewRequests", "Review requests", "Let agents request a review through workspace chat."],
  ],
  teamOffice: [
    ["sharedMachines", "Shared machines", "Use machines your workspace makes available."],
    ["usageDisplay", "Usage display", "See usage information shared in your workspace."],
  ],
  today: [
    ["needsYou", "Needs you", "See work that needs your attention."],
    ["feed", "Feed", "Browse recent workspace events."],
    ["health", "Health", "See health notices from sources your workspace enables."],
  ],
  providerIntegrations: [
    ["plugins", "Plugins", "Use extra services that provide Banneret features."],
  ],
  more: [
    ["teamChat", "Team chat", "Read and send messages in workspace chats."],
    ["workspaceTabs", "Workspace tabs", "Offer a tab for each workspace."],
    [
      "threadTransfer",
      "Move and copy threads",
      "Move or copy a thread between supported projects.",
    ],
    [
      "worktreeHousekeeping",
      "Worktree housekeeping",
      "Check worktree disk use and offer Hub cleanup options.",
    ],
    ["companySearch", "Company search", "Find people and work in your workspace."],
    ["portsPanel", "Ports panel", "Find ports listening on a connected machine."],
    [
      "workspaceFileTransfer",
      "Workspace file transfer",
      "Upload and download files in a connected workspace.",
    ],
  ],
} satisfies Partial<Record<BanneretFeature, ReadonlyArray<FeatureRow>>>;

type FeatureRow = readonly [BanneretFeature, string, string];
const labels = new Map<BanneretFeature, string>(
  [...groups, ...Object.values(details).flat()].map(([key, title]) => [key, title]),
);
const companySections: Partial<Record<BanneretFeature, string>> = {
  boards: "board",
  maps: "map",
  needsYou: "needs",
  feed: "feed",
  sharedMachines: "pool",
  teamChat: "chat",
  health: "health",
  usageDisplay: "usage",
};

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

  const choice = (key: BanneretFeature) =>
    choices?.find((entry) => entry.workspaceId === workspaceId && entry.feature === key)?.enabled;
  const enabled = (key: BanneretFeature) => banneretFeatureEnabled(key, choice);
  function reason(key: BanneretFeature): string | null {
    if (key === "agentSetupSync") return "Agent setup sync will be available in a later update.";
    if (workspace?.kind === "enterprise" && !origin)
      return "Join this workspace on this machine first.";
    if (origin && enrolment?.state !== "configured")
      return "Join this workspace on this machine first.";
    const section = companySections[key];
    if (
      section !== undefined &&
      (!origin || (feed.sectionsKnown && !feed.sections.includes(section)))
    )
      return !origin
        ? "Available in a company workspace."
        : "This relay does not offer this feature.";
    if (details.more.some(([child]) => child === key) && !enabled("more")) return "Requires More.";
    if (
      (banneretFeatureDependencies[key] ?? []).includes("teamChat") &&
      (!origin || (feed.sectionsKnown && !feed.chatFlags?.includes("channels")))
    )
      return "Requires Team chat.";
    const dependency = banneretFeatureDependencies[key]?.find(
      (item) => !enabled(item) || reason(item),
    );
    if (dependency) return `Requires ${labels.get(dependency)}.`;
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
      case "memory":
        return workspace === undefined && !enabled("orchestrators")
          ? "Requires Orchestrators in Personal."
          : null;
      case "companySearch":
        return !origin ? "Available in a company workspace." : null;
      case "teamOffice":
        return !origin ||
          (feed.sectionsKnown && !feed.sections.includes("team")) ||
          !hasRelayPermission(enrolment?.me, "hub.team")
          ? "Requires access to a company team view."
          : null;
      default:
        return null;
    }
  }

  async function save(choice: BanneretFeatureChoice) {
    setPending(choice.feature);
    setError(false);
    const stored = await saveFeature(environmentId, choice).catch(() => false);
    setError(!stored);
    setPending(null);
  }

  function row([key, title, description]: FeatureRow) {
    const unavailable = reason(key);
    return (
      <SettingsRow
        key={key}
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
            checked={!unavailable && enabled(key)}
            disabled={!!unavailable || !writable || choices === undefined || pending !== null}
            onCheckedChange={(enabled) => void save({ workspaceId, feature: key, enabled })}
          />
        }
      />
    );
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
          const unavailable = reason(key);
          const checked = enabled(key);
          const rows: readonly FeatureRow[] | undefined = (
            details as Partial<Record<BanneretFeature, readonly FeatureRow[]>>
          )[key];
          return (
            <div key={key} className="border-t first:border-t-0">
              {row([key, title, description])}
              {rows && (
                <details className="px-3 pb-2 text-sm">
                  <summary className="cursor-pointer text-muted-foreground">
                    More {title} settings
                  </summary>
                  {rows.map(row)}
                </details>
              )}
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
