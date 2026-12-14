import { SandboxControlSettings } from "./SandboxControlSettings";
import { BanneretSettingsDefaults } from "./BanneretSettings";
import { details, groups, labels, type FeatureRow } from "./featureRows";
import { useOptionalSettingsScope } from "../components/settings/SettingsScopeContext";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  DEFAULT_WORKSPACE_LABEL,
  banneretFeatureDependencies,
  banneretTaskFeatures,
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
import { UsageGuardSettings } from "./usageGuard/UsageGuardSettings";
import {
  useFeatureChoices,
  useFeatureProblems,
  useFeaturePolicies,
  saveFeature,
  setFeatureCommand,
  useActiveWorkspaceId,
} from "./featuresStore";
import { CompanyPauseSettings } from "./CompanyPauseControls";
import { PauseRecovery, PauseSetting } from "./Pause";
import { useEnvironmentFeed, watchFeed } from "./relayFeedStore";
import { ConfirmThisDevice } from "./ConfirmThisDevice";
import { memberSafeguardsLine } from "./safeguards.logic";
import { hasRelayPermission } from "./useEnterpriseFeed";
import { useWorkspaces } from "./workspacesStore";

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
  const safeguardsLine =
    workspace?.kind === "enterprise" && joined && enrolment.safeguards
      ? memberSafeguardsLine(enrolment.safeguards)
      : null;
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
  const policy = useFeaturePolicies((state) =>
    workspaceId ? state[environmentId]?.[workspaceId] : undefined,
  );

  const choice = (key: BanneretFeature) =>
    choices?.find((entry) => entry.workspaceId === workspaceId && entry.feature === key)?.enabled;
  const enabled = (key: BanneretFeature) => banneretFeatureEnabled(key, choice);
  function lockedOff(key: BanneretFeature): BanneretFeature | undefined {
    if (policy?.[key]?.enabled === false) return key;
    for (const dependency of banneretFeatureDependencies[key] ?? []) {
      const locked = lockedOff(dependency);
      if (locked) return locked;
    }
  }
  function requires(key: BanneretFeature) {
    const locked = lockedOff(key);
    if (locked === key) return `Requires ${labels.get(key)}, which your company locked off.`;
    const reason = `Requires ${labels.get(key)}.`;
    return locked ? `${reason} Your company locked ${labels.get(locked)} off.` : reason;
  }
  function reason(key: BanneretFeature): string | null {
    if (policy === null) return "Company feature settings are unavailable.";
    if (workspace?.kind === "enterprise" && !origin)
      return "Join this workspace on this machine first.";
    if (origin && enrolment?.state !== "configured")
      return "Join this workspace on this machine first.";
    const section = companySections[key];
    if (
      section !== undefined &&
      !(key === "boards" && feed.elsewhere?.tasks?.owner === "external") &&
      (!origin || (feed.sectionsKnown && !feed.sections.includes(section)))
    )
      return !origin
        ? "Available in a company workspace."
        : "This relay does not offer this feature.";
    if (
      (banneretFeatureDependencies[key] ?? []).includes("teamChat") &&
      (!origin || (feed.sectionsKnown && !feed.chatFlags?.includes("channels")))
    )
      return requires("teamChat");
    const dependency = banneretFeatureDependencies[key]?.find(
      (item) => !enabled(item) || reason(item),
    );
    if (dependency) return requires(dependency);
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
      case "boards":
      case "tasksAndLeases": {
        const owner = feed.elsewhere?.tasks?.owner;
        if (origin && feed.sectionsKnown && owner === "off")
          return "This workspace has no task source.";
        const required = banneretTaskFeatures(key === "boards" ? "boards" : "lease", owner).find(
          (feature) => feature !== key && !enabled(feature),
        );
        return required ? requires(required) : null;
      }
      case "memory":
        return workspace === undefined && !enabled("orchestrators")
          ? "Requires Orchestrators in the Default workspace."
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
    const locked = policy?.[key] !== undefined;
    const notices = [locked ? "Locked by your company" : null, unavailable].filter(Boolean);
    return (
      <SettingsRow
        key={key}
        id={key === "pause" ? "automatic-work" : key}
        title={title}
        description={
          <>
            {description}
            {notices.map((notice) => (
              <span className="block" key={notice}>
                {notice}
              </span>
            ))}
          </>
        }
        control={
          <Switch
            aria-label={title}
            aria-description={notices.length ? notices.join(". ") : undefined}
            checked={policy?.[key]?.enabled ?? (!unavailable && enabled(key))}
            disabled={
              locked || !!unavailable || !writable || choices === undefined || pending !== null
            }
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
            <option value="">{DEFAULT_WORKSPACE_LABEL}</option>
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
      {safeguardsLine && (
        <div className="rounded-lg border px-3 py-3 text-sm">
          <p>{safeguardsLine}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Your workspace admin sets these for your role. They don’t apply to{" "}
            {DEFAULT_WORKSPACE_LABEL}.
          </p>
        </div>
      )}
      {safeguardsLine && enrolment?.safeguards?.deviceConfirmation && workspace && (
        <ConfirmThisDevice environmentId={environmentId} workspace={workspace.name} />
      )}
      {origin && joined && <CompanyPauseSettings key={origin} id={environmentId} origin={origin} />}
      <SettingsSection title="Workspace features">
        <SettingsRow
          id="agentSetupSync"
          title="Agent setup sync"
          description="Share selected agent settings between providers on this machine."
          control={
            <Link
              to="/settings/agent-setup-sync"
              search={{ machine: environmentId }}
              className="text-sm underline"
            >
              Agent setup sync
            </Link>
          }
        />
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
                    {key === "more" ? "More workspace settings" : `More ${title} settings`}
                  </summary>
                  {rows.map(row)}
                </details>
              )}
              {key === "pause" &&
                (!unavailable || policy === null) &&
                (checked && !unavailable ? (
                  <details className="px-3 pb-2 text-sm">
                    <summary className="cursor-pointer text-muted-foreground">
                      Pause controls
                    </summary>
                    <PauseSetting
                      id={environmentId}
                      label={origin === undefined ? "This machine" : "Your machines"}
                      origin={origin}
                    />
                  </details>
                ) : (
                  <PauseRecovery id={environmentId} origin={origin} />
                ))}
            </div>
          );
        })}
      </SettingsSection>
      {enabled("sharedMachines") && (
        <SandboxControlSettings
          environmentId={environmentId}
          relayOrigin={joined ? origin : undefined}
        />
      )}
      <BanneretSettingsDefaults environmentId={environmentId} />
      <UsageGuardSettings environmentId={environmentId} />
    </>
  );
}
