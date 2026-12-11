// Banneret Hub: a persona manager's screens. One persona's settings (the bundle waiting for review,
// who may ask for what, memory proposals, activity) and the built-in templates to add another.
import {
  RolesResponse,
  type PersonaHubAction,
  type PersonaHubSettings,
  type PersonaHubTemplate,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useEffect, useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../../components/ui/select";
import { chatRpc } from "../chat/client";
import type { RelayTarget } from "../enrolmentStore";
import { QuietLine } from "../ui/QuietLine";
import { RelativeTime } from "../ui/RelativeTime";
import { Section, SectionRow } from "../ui/Section";
import {
  BundleDialog,
  DelegationDialog,
  ModelsDialog,
  NameDialog,
  RulesDialog,
  ScopeDialog,
  type RoleChoice,
} from "./PersonaDialogs";
import {
  activityLabel,
  bundleStatus,
  delegationText,
  handlingLabel,
  modelText,
  refusalMessage,
  tierChoices,
  tierLabel,
  toolText,
} from "./personas.logic";
import { runPersonaAction } from "./personasStore";

const decodeRoles = Schema.decodeUnknownSync(RolesResponse);

function Problem(props: { readonly text: string }) {
  return (
    <p role="alert" className="text-destructive-foreground text-sm">
      {props.text}
    </p>
  );
}

/** One setting: what it is on the left, its control on the right. */
function Setting(props: {
  readonly name: string;
  readonly detail: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-2.5 py-2">
      <div className="flex min-w-0 flex-col">
        <span className="font-medium text-sm">{props.name}</span>
        <span className="break-words text-muted-foreground text-xs">{props.detail}</span>
      </div>
      <div className="shrink-0">{props.children}</div>
    </div>
  );
}

export function PersonaSettingsView(props: {
  readonly target: RelayTarget;
  readonly personaId: string;
}) {
  const { environmentId, relayOrigin } = props.target;
  const { personaId } = props;
  const [settings, setSettings] = useState<PersonaHubSettings | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<
    "name" | "models" | "bundle" | "scope" | "rules" | "delegations" | null
  >(null);
  const [roles, setRoles] = useState<ReadonlyArray<RoleChoice>>([]);
  const [decided, setDecided] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads this persona's settings from the relay while shown
  useEffect(() => {
    let current = true;
    const target = { environmentId, relayOrigin };
    void runPersonaAction(target, { kind: "settings", personaId }).then((result) => {
      if (!current) return;
      if (result.kind === "settings") setSettings(result.settings);
      setProblem(refusalMessage(result));
    });
    // The role list only feeds the rule dialog; without it the role is typed.
    void chatRpc
      .run(target, { kind: "roles", action: { op: "list" } })
      .then((reply) => {
        if (current) setRoles(decodeRoles(reply).items.map(({ id, name }) => ({ id, name })));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [environmentId, relayOrigin, personaId]);
  const apply = async (action: PersonaHubAction) => {
    setBusy(true);
    setProblem(null);
    const result = await runPersonaAction(props.target, action);
    setBusy(false);
    if (result.kind === "settings") setSettings(result.settings);
    setProblem(refusalMessage(result));
    if (result.kind === "changed") {
      const read = await runPersonaAction(props.target, { kind: "settings", personaId });
      if (read.kind === "settings") setSettings(read.settings);
    }
    return result;
  };
  if (settings === null)
    return problem ? <Problem text={problem} /> : <QuietLine fact="Loading…" />;
  const save = (change: Extract<PersonaHubAction, { kind: "saveSettings" }>["change"]) =>
    apply({ kind: "saveSettings", personaId, change });
  /** A dialog stays open until the relay takes its change. */
  const closing = async (applied: ReturnType<typeof apply>) => {
    const result = await applied;
    if (result.kind === "settings") setDialog(null);
    return result;
  };
  const { bundle, pending } = settings;
  const delegations = bundle?.delegations ?? [];
  const roleName = (role: string) => roles.find(({ id }) => id === role)?.name ?? role;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {problem && <Problem text={problem} />}
      <Section title="Bundle">
        <div className="flex flex-col gap-2 px-2.5 py-2">
          {bundle && (
            <details className="min-w-0 text-sm">
              <summary className="cursor-pointer font-medium">
                Instructions, skills and tools
              </summary>
              <div className="flex flex-col gap-3 pt-2">
                <p className="whitespace-pre-wrap break-words">{bundle.instructions}</p>
                {bundle.skills.map((skill) => (
                  <div key={skill.name} className="flex flex-col">
                    <span className="font-medium">Skill: {skill.name}</span>
                    <span className="whitespace-pre-wrap break-words text-muted-foreground">
                      {skill.text}
                    </span>
                  </div>
                ))}
                {bundle.tools.length === 0 ? (
                  <p className="text-muted-foreground">No extra tools.</p>
                ) : (
                  <ul aria-label="Tools" className="text-muted-foreground">
                    {bundle.tools.map((tool) => (
                      <li key={tool.name} className="break-words">
                        {toolText(tool)}
                      </li>
                    ))}
                  </ul>
                )}
                {bundle.settings && (
                  <pre className="overflow-x-auto text-muted-foreground text-xs">
                    {bundle.settings}
                  </pre>
                )}
              </div>
            </details>
          )}
          {settings.earlierVersions.length > 0 && (
            <details className="min-w-0 text-sm">
              <summary className="cursor-pointer font-medium">Earlier versions</summary>
              <p className="pt-2 text-muted-foreground text-xs">
                Restoring copies a version into a new one, which waits for approval.
              </p>
              <ul aria-label="Earlier versions" className="flex flex-col gap-1 pt-1">
                {settings.earlierVersions.map((earlier) => (
                  <li
                    key={earlier.bundleHash}
                    className="flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="text-muted-foreground">
                      Version {earlier.version} · <RelativeTime at={earlier.createdAt} />
                      {earlier.version === settings.approvedVersion && " · approved"}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      aria-label={`Restore version ${earlier.version}`}
                      onClick={() =>
                        void apply({
                          kind: "restoreBundle",
                          personaId,
                          bundleHash: earlier.bundleHash,
                        })
                      }
                    >
                      Restore this version
                    </Button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {pending?.changesDelegations && settings.approvedVersion !== null && (
            <p className="text-warning text-xs">
              Version {pending.version} changes what the persona may delegate. Approving it makes
              the person on duty reload the persona, and grants already given are refused.
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-muted-foreground text-xs">{bundleStatus(settings)}</span>
            {bundle && (
              <Button
                className="ml-auto"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setDialog("bundle")}
              >
                Edit bundle
              </Button>
            )}
            {pending && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void apply({
                    kind: "approveBundle",
                    personaId,
                    bundleHash: pending.bundleHash,
                  })
                }
              >
                Approve version {pending.version}
              </Button>
            )}
          </div>
        </div>
      </Section>
      <Section title="Access and request rules">
        <Setting name="Name" detail={settings.name}>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDialog("name")}>
            Edit name
          </Button>
        </Setting>
        <Setting
          name="Allowed models"
          detail={
            <span className="whitespace-pre-wrap">{modelText(settings.models) || "Any model"}</span>
          }
        >
          <div className="flex flex-wrap items-center justify-end gap-2">
            {settings.models.length > 0 && (
              <Select
                value={String(settings.minimumTier ?? 1)}
                onValueChange={(value) => {
                  const tier = Number(value);
                  void save({ minimumTier: tier > 1 ? tier : null });
                }}
              >
                <SelectTrigger aria-label="Minimum model tier" disabled={busy}>
                  {tierLabel(settings.minimumTier ?? 1)}
                </SelectTrigger>
                <SelectPopup>
                  {tierChoices(settings).map((tier) => (
                    <SelectItem key={tier} value={String(tier)}>
                      {tierLabel(tier)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            )}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setDialog("models")}>
              Edit models
            </Button>
          </div>
        </Setting>
        <Setting
          name="Repository access"
          detail={settings.repositories.join(", ") || "No repositories"}
        >
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDialog("scope")}>
            Edit scope
          </Button>
        </Setting>
        <Setting
          name="Request approval"
          detail={
            <>
              Human approval applies unless a role rule changes it.
              {settings.rules.map((rule) => {
                const role = roleName(rule.role);
                return (
                  <span
                    key={`${rule.requestType}/${rule.role}`}
                    className="flex flex-wrap items-center gap-x-2"
                  >
                    <span>
                      {rule.requestType} · {role} · {handlingLabel[rule.handling]}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      aria-label={`Remove rule ${rule.requestType} for ${role}`}
                      onClick={() =>
                        void save({
                          removeRule: { requestType: rule.requestType, role: rule.role },
                        })
                      }
                    >
                      Remove
                    </Button>
                  </span>
                );
              })}
            </>
          }
        >
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDialog("rules")}>
            Edit rules
          </Button>
        </Setting>
        <Setting
          name="Delegated permissions"
          detail={
            <>
              {delegations.length === 0
                ? "The persona grants no permissions."
                : delegations.map((delegation) => (
                    <span key={delegation.permission} className="block">
                      {delegationText(delegation, roleName)}
                    </span>
                  ))}
              {pending?.changesDelegations && (
                <span className="block text-warning">
                  Not in force until version {pending.version} is approved.
                </span>
              )}
            </>
          }
        >
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !bundle}
            onClick={() => setDialog("delegations")}
          >
            Edit permissions
          </Button>
        </Setting>
        <Setting
          name="Buffer requests while on duty"
          detail="Let the holder decide when to read the next requests."
        >
          <Checkbox
            aria-label="Buffer requests while on duty"
            checked={settings.bufferWhileHeld}
            disabled={busy}
            onCheckedChange={(checked) => void save({ bufferWhileHeld: checked === true })}
          />
        </Setting>
        <Setting
          name="Show usage percentage"
          detail="Show provider usage-window percentage by operator."
        >
          <Checkbox
            aria-label="Show usage percentage"
            checked={settings.showUsage}
            disabled={busy}
            onCheckedChange={(checked) => void save({ showUsage: checked === true })}
          />
        </Setting>
      </Section>
      <Section title="Memory proposals">
        {decided && (
          <p role="status" className="px-2.5 py-2 text-muted-foreground text-xs">
            Decision recorded
          </p>
        )}
        {settings.proposals.length === 0 && !decided && (
          <p className="px-2.5 py-2 text-muted-foreground text-xs">
            Notes the persona wants every holder to remember show here.
          </p>
        )}
        {settings.proposals.map((proposal) => (
          <div key={proposal.id} className="flex flex-col gap-2 px-2.5 py-2">
            <div className="flex min-w-0 flex-col">
              <span className="whitespace-pre-wrap break-words text-sm">{proposal.text}</span>
              <span className="text-muted-foreground text-xs">
                Proposed by {proposal.proposedBy.login}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["accept", "Add to shared memory"],
                  ["refuse", "Keep private"],
                ] as const
              ).map(([decision, label]) => (
                <Button
                  key={decision}
                  size="sm"
                  variant={decision === "accept" ? "default" : "outline"}
                  disabled={busy}
                  onClick={async () => {
                    const result = await apply({
                      kind: "decideMemory",
                      personaId,
                      memoryId: proposal.id,
                      decision,
                    });
                    if (result.kind === "settings") setDecided(true);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
        ))}
      </Section>
      <Section title="Activity">
        {settings.activity.length === 0 ? (
          <p className="px-2.5 py-2 text-muted-foreground text-xs">Nothing yet.</p>
        ) : (
          <ul aria-label="Persona activity">
            {settings.activity.map((entry) => (
              <li key={entry.id} className="flex flex-col px-2.5 py-2">
                <span className="break-words text-sm">{activityLabel(entry)}</span>
                <span className="text-muted-foreground text-xs">
                  Requested by {entry.requester.login} · Run by {entry.operator.login} ·{" "}
                  <RelativeTime at={entry.at} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {dialog === "name" && (
        <NameDialog
          name={settings.name}
          onClose={() => setDialog(null)}
          onSave={(name) => closing(save({ name }))}
        />
      )}
      {dialog === "models" && (
        <ModelsDialog
          models={settings.models}
          minimumTier={settings.minimumTier}
          onClose={() => setDialog(null)}
          onSave={(models) => closing(save({ models }))}
        />
      )}
      {dialog === "bundle" && bundle && (
        <BundleDialog
          bundle={bundle}
          onClose={() => setDialog(null)}
          onSave={(edit) => closing(apply({ kind: "saveBundle", personaId, ...edit }))}
        />
      )}
      {dialog === "scope" && (
        <ScopeDialog
          repositories={settings.repositories}
          onClose={() => setDialog(null)}
          onSave={(repositories) => closing(save({ repositories }))}
        />
      )}
      {dialog === "delegations" && bundle && (
        <DelegationDialog
          bundle={bundle}
          roles={roles}
          onClose={() => setDialog(null)}
          onSave={(edit) => closing(apply({ kind: "saveDelegations", personaId, ...edit }))}
        />
      )}
      {dialog === "rules" && (
        <RulesDialog
          roles={roles}
          onClose={() => setDialog(null)}
          onSave={(rule) => closing(save({ rule }))}
        />
      )}
    </div>
  );
}

/** The built-in templates. Using one adds a persona whose first version waits for review. */
export function PersonaTemplates(props: {
  readonly target: RelayTarget;
  readonly onCreated: (personaId: string) => void;
}) {
  const { environmentId, relayOrigin } = props.target;
  const [templates, setTemplates] = useState<ReadonlyArray<PersonaHubTemplate> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the Hub's built-in templates while shown
  useEffect(() => {
    let current = true;
    void runPersonaAction({ environmentId, relayOrigin }, { kind: "templates" }).then((result) => {
      if (!current) return;
      if (result.kind === "templates") setTemplates(result.items);
      setProblem(refusalMessage(result));
    });
    return () => {
      current = false;
    };
  }, [environmentId, relayOrigin]);
  return (
    <Section title="Templates">
      {problem && (
        <p role="alert" className="px-2.5 py-2 text-destructive-foreground text-sm">
          {problem}
        </p>
      )}
      {templates === null && !problem && (
        <p className="px-2.5 py-2 text-muted-foreground text-xs">Loading…</p>
      )}
      {templates?.map((template) => (
        <SectionRow key={template.id}>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-medium">{template.name}</span>
            <span className="text-muted-foreground text-xs">{template.description}</span>
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            aria-label={`Use template ${template.name}`}
            onClick={async () => {
              setBusy(true);
              setProblem(null);
              const result = await runPersonaAction(props.target, {
                kind: "useTemplate",
                templateId: template.id,
              });
              setBusy(false);
              if (result.kind === "created") props.onCreated(result.personaId);
              else setProblem(refusalMessage(result));
            }}
          >
            Use template
          </Button>
        </SectionRow>
      ))}
    </Section>
  );
}
