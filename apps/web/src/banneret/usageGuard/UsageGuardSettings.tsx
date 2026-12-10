// Banneret Hub: Settings → Banneret → Usage guard. One guard for each provider account; its thresholds
// belong to the account and apply in every workspace that uses it. A company can only set a stricter cap
// for its own workspace. Each workspace has its own fallback list and switch options. Percentages only.
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type ModelSelection,
  type ProviderDriverKind,
  type UsageGuardAccountView,
  type UsageGuardStatus,
  type UsageGuardWorkspaceSettings,
  type UsageSwitchOptions,
  type UsageThresholdKind,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArrowUpIcon,
  BuildingIcon,
  GaugeIcon,
  LockIcon,
  UserIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Switch } from "../../components/ui/switch";
import { toastManager } from "../../components/ui/toast";
import { UsageAccessDialog } from "../../components/usage/UsageAccessDialog";
import { useEnvironmentProviders } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { UsageBar } from "./UsageBar";
import {
  accountState,
  moveUp,
  shownThresholds,
  thresholdText,
  previewSummary,
  removeAt,
  settingsOf,
  shortLabel,
  stateWord,
  THRESHOLD_KINDS,
  thresholdChoices,
  withThreshold,
} from "./logic";
import {
  resumeAccount,
  saveAccount,
  saveWorkspace,
  useCanChangeUsageGuard,
  useUsageGuard,
  type GuardOutcome,
} from "./store";

const optionRows: ReadonlyArray<{
  key: keyof UsageSwitchOptions;
  title: string;
  description: string;
}> = [
  {
    key: "runningChats",
    title: "Also switch chats after their turn",
    description: "Uses the provider switch the Hub already offers a chat.",
  },
  {
    key: "orchestrator",
    title: "Include this workspace's orchestrator",
    description: "Off by default: the orchestrator keeps working on its own model.",
  },
  {
    key: "switchBack",
    title: "Switch back when the usage window resets",
    description: "Everything the switch moved goes back to its earlier model.",
  },
  {
    key: "withoutAsking",
    title: "Without asking",
    description:
      "Off: the switch waits for your OK on an approval card. On: it happens at once and you see a report with Undo.",
  },
];

const report = (result: GuardOutcome) => {
  if (!result.ok) toastManager.add({ type: "error", title: result.message });
};

function ThresholdSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | undefined;
  onChange: (value: number | null) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <select
        aria-label={label}
        value={value ?? ""}
        onChange={(event) =>
          onChange(event.target.value === "" ? null : Number(event.target.value))
        }
        className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground disabled:opacity-60"
      >
        {thresholdChoices.map((choice) => (
          <option key={choice ?? "off"} value={choice ?? ""}>
            {choice === null ? "Off" : `${choice}%`}
          </option>
        ))}
      </select>
    </label>
  );
}

/** T3's own usage-access prompt, for the instances still waiting for an answer. */
function AllowUsageAccess({
  environmentId,
  account,
}: {
  environmentId: EnvironmentId;
  account: UsageGuardAccountView;
}) {
  const [open, setOpen] = useState(false);
  const canAnswer = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  if (!canAnswer) return null;
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        className="ml-auto shrink-0"
        onClick={() => setOpen(true)}
      >
        Allow usage access
      </Button>
      {open && (
        <UsageAccessDialog
          prompts={(account.needsUsageAccess ?? []).map((instanceId) => ({
            environmentId,
            environmentLabel: "",
            instanceId,
            driver: account.driver as ProviderDriverKind,
          }))}
          onOpenChange={setOpen}
        />
      )}
    </>
  );
}

function AccountCard({
  environmentId,
  account,
  canChange,
}: {
  environmentId: EnvironmentId;
  account: UsageGuardAccountView;
  canChange: boolean;
}) {
  // Only a verified person's session gets controls; anyone else, and a company's own account, reads values.
  const editable = canChange && !account.readOnly;
  const state = accountState(account);
  const unreadable = account.reading.kind !== "percent";
  const shown = shownThresholds(account);
  const lowered = account.workspaces.filter((view) => view.companySet.length > 0);
  const stopped = account.workspaces.filter((view) => view.state === "stopped");
  const save = (next: Partial<{ enabled: boolean; thresholds: typeof account.thresholds }>) =>
    void saveAccount(environmentId, {
      accountKey: account.accountKey,
      enabled: next.enabled ?? account.enabled,
      thresholds: next.thresholds ?? account.thresholds,
    }).then(report);
  return (
    <section
      aria-label={account.label}
      className="space-y-3 rounded-xl border border-border bg-card p-3 text-sm"
    >
      <header className="flex flex-wrap items-center gap-2">
        <GaugeIcon className="size-4" aria-hidden />
        <h3 className="font-medium">{account.label}</h3>
        {account.readOnly && (
          <Badge size="sm" variant="info">
            <BuildingIcon aria-hidden />
            Provided by your company
          </Badge>
        )}
        <Badge
          size="sm"
          variant={state === "stopped" ? "error" : state === "normal" ? "success" : "warning"}
          className="ml-auto"
        >
          {stateWord({ state })}
        </Badge>
        {editable ? (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Guard
            <Switch
              aria-label={`Guard on for ${account.label}`}
              checked={account.enabled}
              onCheckedChange={(enabled) => save({ enabled })}
            />
          </label>
        ) : (
          <span className="text-xs text-muted-foreground">
            Guard {account.enabled ? "on" : "off"}
          </span>
        )}
      </header>
      {account.workspaces.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span>Used in</span>
          {account.workspaces.map((view) => (
            <Badge key={view.workspaceId} size="sm" variant="outline">
              {view.workspaceId === "personal" ? (
                <UserIcon aria-hidden />
              ) : (
                <BuildingIcon aria-hidden />
              )}
              {view.name}
              {view.state !== "off" && view.state !== "normal" ? ` · ${stateWord(view)}` : ""}
            </Badge>
          ))}
        </div>
      )}
      <UsageBar account={account} workspaceId={account.workspaces[0]?.workspaceId} />
      {unreadable && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/8 p-2 text-xs"
        >
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            Usage can't be read
            {account.needsUsageAccess ? " until you allow it" : ""}, so the guard does nothing for
            this account. It never guesses from past use.
          </span>
          {account.needsUsageAccess && (
            <AllowUsageAccess environmentId={environmentId} account={account} />
          )}
        </div>
      )}
      {editable ? (
        <div className="grid grid-cols-3 gap-2">
          {THRESHOLD_KINDS.map(({ kind, label }) => (
            <ThresholdSelect
              key={kind}
              label={`${label} · ${shortLabel(account)}`}
              value={account.thresholds[kind as UsageThresholdKind]}
              onChange={(value) =>
                save({ thresholds: withThreshold(account.thresholds, kind, value) })
              }
            />
          ))}
        </div>
      ) : (
        <p aria-label={`Thresholds for ${account.label}`} className="text-xs text-muted-foreground">
          {thresholdText(shown)}
        </p>
      )}
      {account.readOnly && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <LockIcon className="size-3" aria-hidden />
          Thresholds are read-only. Only your company's configuration changes them.
        </p>
      )}
      {lowered.map((view) => (
        <p
          key={view.workspaceId}
          className="flex items-start gap-1.5 text-xs text-muted-foreground"
        >
          <LockIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
          <span>
            {view.name} sets a stricter cap
            {view.companySet.map((kind) => ` · ${kind} at ${view.effective[kind]}%`).join("")}. It
            applies to {view.name} only. The lower value wins, and it can't be raised or removed
            here.
          </span>
        </p>
      ))}
      {stopped.map((view) => (
        <div key={view.workspaceId} className="flex items-center gap-2 text-xs">
          <span>New work on this account is held in {view.name}.</span>
          {canChange && (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                void resumeAccount(environmentId, {
                  accountKey: account.accountKey,
                  workspaceId: view.workspaceId,
                }).then(report)
              }
            >
              Resume
            </Button>
          )}
        </div>
      ))}
    </section>
  );
}

function FallbackLabel({
  selection,
  providers,
}: {
  selection: ModelSelection;
  providers: ReadonlyArray<{
    instanceId: string;
    displayName?: string | undefined;
    driver: string;
  }>;
}) {
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  return (
    <span>
      {provider ? (provider.displayName ?? provider.driver) : selection.instanceId}
      <small className="ml-1 text-muted-foreground">{selection.model}</small>
    </span>
  );
}

function WorkspaceCard({
  environmentId,
  status,
  workspaceId,
  name,
  canChange,
}: {
  environmentId: EnvironmentId;
  status: UsageGuardStatus;
  workspaceId: string;
  name: string;
  canChange: boolean;
}) {
  const settings = settingsOf(status, workspaceId);
  const providers = (useEnvironmentProviders().get(environmentId) ?? []).filter(
    (provider) => provider.enabled && provider.installed,
  );
  const [instance, setInstance] = useState("");
  const [model, setModel] = useState("");
  const save = (next: Partial<UsageGuardWorkspaceSettings>) =>
    void saveWorkspace(environmentId, { ...settings, ...next }).then(report);
  const preview = status.accounts
    .flatMap((account) => account.workspaces.filter((view) => view.workspaceId === workspaceId))
    .find((view) => view.switch?.preview)?.switch?.preview;
  return (
    <section
      aria-label={`${name} fallbacks`}
      className="space-y-2 rounded-xl border border-border bg-card p-3 text-sm"
    >
      <header className="flex items-center gap-2">
        {workspaceId === "personal" ? (
          <UserIcon className="size-4" aria-hidden />
        ) : (
          <BuildingIcon className="size-4" aria-hidden />
        )}
        <h3 className="font-medium">{name} · Switch fallbacks</h3>
      </header>
      <p className="text-xs text-muted-foreground">
        In order. The first one that can take work moves the projects. An empty list starts from
        your saved fallback model.
      </p>
      <ol aria-label={`${name} fallback list`} className="space-y-1">
        {settings.fallbacks.map((selection, index) => (
          <li
            key={`${selection.instanceId}:${selection.model}`}
            className="flex items-center gap-2 rounded-md border border-border px-2 py-1"
          >
            <span className="w-4 text-xs text-muted-foreground">{index + 1}</span>
            <FallbackLabel selection={selection} providers={providers} />
            {canChange && (
              <span className="ml-auto flex gap-1">
                {index > 0 && (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Move up"
                    onClick={() => save({ fallbacks: moveUp(settings.fallbacks, index) })}
                  >
                    <ArrowUpIcon aria-hidden />
                  </Button>
                )}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Remove"
                  onClick={() => save({ fallbacks: removeAt(settings.fallbacks, index) })}
                >
                  <XIcon aria-hidden />
                </Button>
              </span>
            )}
          </li>
        ))}
      </ol>
      {canChange && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!instance || !model) return;
            save({
              fallbacks: [...settings.fallbacks, { instanceId: instance, model } as ModelSelection],
            });
            setModel("");
          }}
        >
          <select
            aria-label={`Fallback provider for ${name}`}
            value={instance}
            onChange={(event) => {
              setInstance(event.target.value);
              setModel("");
            }}
            className="h-8 rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="">Provider…</option>
            {providers.map((provider) => (
              <option key={provider.instanceId} value={provider.instanceId}>
                {provider.displayName ?? provider.driver}
              </option>
            ))}
          </select>
          <select
            aria-label={`Fallback model for ${name}`}
            value={model}
            disabled={!instance}
            onChange={(event) => setModel(event.target.value)}
            className="h-8 rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="">Model…</option>
            {(providers.find((provider) => provider.instanceId === instance)?.models ?? []).map(
              (entry) => (
                <option key={entry.slug} value={entry.slug}>
                  {entry.name}
                </option>
              ),
            )}
          </select>
          <Button size="sm" variant="outline" type="submit" disabled={!instance || !model}>
            Add a fallback
          </Button>
        </form>
      )}
      {optionRows.map(({ key, title, description }) => (
        <SettingsRow
          key={key}
          title={title}
          description={description}
          control={
            <Switch
              aria-label={`${title} for ${name}`}
              checked={settings.options[key]}
              disabled={!canChange}
              onCheckedChange={(checked) =>
                save({ options: { ...settings.options, [key]: checked } })
              }
            />
          }
        />
      ))}
      {preview && (
        <p className="text-xs text-muted-foreground">
          A switch now would move {previewSummary(preview)}.
        </p>
      )}
    </section>
  );
}

export function UsageGuardSettings({ environmentId }: { environmentId: EnvironmentId }) {
  const status = useUsageGuard(environmentId);
  const canChange = useCanChangeUsageGuard(environmentId);
  const workspaces = new Map(
    (status?.accounts ?? []).flatMap((account) =>
      account.workspaces.map((view) => [view.workspaceId, view.name] as const),
    ),
  );
  return (
    <SettingsSection
      id="usage-guard"
      variant="plain"
      title="Usage guard"
      icon={<GaugeIcon className="size-4" aria-hidden />}
      description="One guard for each provider account. Its thresholds belong to the account and apply in every workspace that uses it. A company can only set a stricter cap for its own workspace, never raise or remove one. Percentages only, no money."
    >
      {!status ? (
        <p className="px-3 text-sm text-muted-foreground sm:px-4">Reading usage…</p>
      ) : status.accounts.length === 0 ? (
        <p className="px-3 text-sm text-muted-foreground sm:px-4">
          No provider account is signed in.
        </p>
      ) : (
        <div className="max-w-2xl space-y-3 px-3 sm:px-4">
          {!canChange && (
            <p className="text-xs text-muted-foreground">
              Change the usage guard from a confirmed device. To confirm this device, open{" "}
              <Link to="/settings/access" className="underline">
                Settings › Sharing &amp; access
              </Link>
              .
            </p>
          )}
          {status.accounts.map((account) => (
            <AccountCard
              key={account.accountKey}
              environmentId={environmentId}
              account={account}
              canChange={canChange}
            />
          ))}
          <h3 className="pt-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Per workspace
          </h3>
          {[...workspaces].map(([workspaceId, name]) => (
            <WorkspaceCard
              key={workspaceId}
              environmentId={environmentId}
              status={status}
              workspaceId={workspaceId}
              name={name}
              canChange={canChange}
            />
          ))}
        </div>
      )}
    </SettingsSection>
  );
}
