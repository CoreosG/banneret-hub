// Banneret Hub: the optional summary an orchestrator chat can prepare before a picked provider
// switch. It only ever adds text to the message box. The person sends it, or does not.
// Earlier history is read only while its box is ticked; every request says which it is.
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ServerProvider,
  SwitchDraft,
  ThreadId,
} from "@t3tools/contracts";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

import type { ChatComposerHandle } from "../components/chat/ChatComposer";
import { RedactedSensitiveText } from "../components/settings/RedactedSensitiveText";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Radio, RadioGroup } from "../components/ui/radio-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { getTextGenerationModelOptionsByInstance } from "../modelSelection";
import {
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
  type ProviderInstanceEntry,
} from "../providerInstances";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { countLabel } from "./countLabel";

const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "banneret:switch-draft",
  tag: "memory.switchDraft",
});

type Input = Parameters<typeof command.run>[1]["input"];
type Step = Pick<Input, "action" | "revision" | "instanceId" | "model" | "consent"> & {
  readonly includeEarlier: boolean;
};

export interface SwitchTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly fromInstanceId: ProviderInstanceId;
  /** The model of the last run. */
  readonly currentModel: string;
  readonly toInstanceId: ProviderInstanceId;
  readonly toModel: string;
}

interface Source {
  /** The scope this revision was previewed for. The two travel together. */
  readonly includeEarlier: boolean;
  readonly revision: string;
  readonly scope: string;
  readonly warning?: string | undefined;
  readonly count: number;
}

// The one state of the dialog, all in memory. Close, or a new chat, machine, destination, model
// or role, or a reload, drops it and stops the running request.
type Phase =
  // On open, "Check again" and a scope change: to ready, stale, blocked or unreadable.
  | { readonly name: "previewing" }
  // Generate: to generating. A scope change: to previewing. Choosing a model asks nothing.
  | { readonly name: "ready"; readonly source: Source; readonly note?: string }
  // To review, stale or blocked; back to ready when it fails or is cancelled.
  | { readonly name: "generating"; readonly source: Source }
  // "Add to message": to validating. "Start over": to previewing.
  // Validating closes the dialog once added, or says stale or blocked; else back to review.
  | {
      readonly name: "review" | "validating";
      readonly source: Source;
      readonly text: string;
      readonly note?: string;
    }
  // Check again only previews. A refusal with no known remedy can only close.
  | { readonly name: "stale" | "unreadable" }
  | { readonly name: "blocked"; readonly remedy: SwitchDraft["remedy"] };

// A refused request can carry provider or policy text. Only show our own instructions.
const guidance = {
  account_required:
    "Close this dialog and choose a Claude account for the thread’s machine in Manage workspaces → Claude. Then prepare the summary again in this thread.",
  account_changed:
    "Confirm the changed login in Manage workspaces → Claude on the thread’s machine, then try again.",
  account_unavailable:
    "Check the Claude sign-in on the thread’s machine in Settings → Providers, then try again.",
  selection_conflict:
    "Select the workspace’s Claude account again. If this thread used a different Claude login or profile, start a new thread.",
  usage_held: "This Claude account is on hold. Try again when usage resets or the hold is lifted.",
  workspace_unknown:
    "Check the project’s workspace on the machine running this thread, then try again.",
  quota:
    "This account has reached its usage limit. Choose another model or try again after the limit resets.",
  model_unavailable:
    "This model or account is unavailable. Choose another model or check Settings → Providers.",
  scanner_unavailable:
    "The relay cannot check this chat for secrets right now. Try again when it reconnects.",
  policy: "This machine’s policy blocks that model. Choose a permitted model.",
} satisfies Record<NonNullable<SwitchDraft["remedy"]>, string>;

function refusal(answer: SwitchDraft): Phase {
  return answer.status === "stale" ? { name: "stale" } : { name: "blocked", remedy: answer.remedy };
}

/** Whether this machine may offer the preparation at all. */
export const useCanPrepareSwitch = (environmentId: EnvironmentId) =>
  useAtomValue(command.permissionAtom(environmentId));

/** Two instances can be given one name. They are numbered; the email stays behind its blur. */
function accountName(entry: ProviderInstanceEntry, entries: ReadonlyArray<ProviderInstanceEntry>) {
  const twins = entries.filter((other) => other.displayName === entry.displayName);
  return twins.length < 2
    ? entry.displayName
    : `${entry.displayName} (account ${twins.indexOf(entry) + 1})`;
}

function describeModel(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  instanceId: ProviderInstanceId,
  model: string,
  now: number,
) {
  const entry = entries.find((candidate) => candidate.instanceId === instanceId);
  const listed = entry?.models.find((candidate) => candidate.slug === model);
  const window = entry && exhaustedUsageWindow(entry.snapshot, now, model);
  const problem =
    !entry || !entry.enabled || !entry.installed || !entry.isAvailable
      ? "isn't available on this machine"
      : entry.snapshot.auth.status === "unauthenticated"
        ? "is signed out"
        : !isProviderInstancePickerReady(entry)
          ? "isn't ready"
          : entry.snapshot.supportsTextGeneration === false ||
              listed?.supportsTextGeneration === false
            ? "can't write summaries"
            : window
              ? window.resetsAt
                ? `has no usage left until ${new Date(window.resetsAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
                : "has no usage left"
              : null;
  return {
    key: JSON.stringify([instanceId, model]),
    instanceId,
    model,
    name: listed?.name ?? model,
    account: entry ? accountName(entry, entries) : "an account that is no longer set up",
    plan: entry?.snapshot.auth.label,
    email: entry?.snapshot.auth.email,
    usage: (entry?.snapshot.usageLimits?.windows ?? [])
      .filter((limit) => !limit.modelIds || limit.modelIds.includes(model))
      .map((limit) => `${limit.label} ${Math.round(limit.usedPercent)}% used`)
      .join(" · "),
    problem,
  };
}

type DraftModel = ReturnType<typeof describeModel>;

function ModelChoice({
  value,
  title,
  model,
}: {
  value: "current" | "target";
  title: string;
  model: DraftModel;
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <Radio value={value} disabled={model.problem !== null} className="mt-0.5" />
      <span className="min-w-0 wrap-anywhere">
        <span className="font-medium">{title}</span>
        <span className="block text-muted-foreground">
          {model.name} · {model.account}
        </span>
      </span>
    </label>
  );
}

export function SwitchPreparation({
  target,
  providers,
  projectId,
  composerRef,
  onClose,
}: {
  target: SwitchTarget;
  providers: ReadonlyArray<ServerProvider>;
  projectId: ProjectId | null;
  composerRef: RefObject<ChatComposerHandle | null>;
  onClose: () => void;
}) {
  const { environmentId, threadId, fromInstanceId, toInstanceId, toModel } = target;
  const navigate = useNavigate();
  const settings = useEnvironmentSettings(environmentId);
  const [now] = useState(Date.now);
  const [phase, setPhase] = useState<Phase>({ name: "previewing" });
  const [choice, setChoice] = useState<"current" | "target" | "other">("current");
  const [otherKey, setOtherKey] = useState<string | null>(null);
  const [includeEarlier, setIncludeEarlier] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const added = useRef(false);

  const entries = providerInstanceEntriesFor(providers, settings, projectId);
  const current = describeModel(entries, fromInstanceId, target.currentModel, now);
  const destination = describeModel(entries, toInstanceId, toModel, now);
  const generators = getTextGenerationModelOptionsByInstance(settings, providers);
  const others = entries
    .flatMap((entry) =>
      (generators.get(entry.instanceId) ?? []).map((option) => ({
        ...describeModel(entries, entry.instanceId, option.slug, now),
        name: option.name,
      })),
    )
    .filter(
      (model) =>
        model.problem === null && model.key !== current.key && model.key !== destination.key,
    );
  const chosen =
    choice === "current"
      ? current
      : choice === "target"
        ? destination
        : others.find((model) => model.key === otherKey);

  /** One request at a time. `undefined` means a newer one, or a close, replaced this one. */
  async function ask(step: Step) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const result = await runAtomCommand(
      appAtomRegistry,
      command,
      { environmentId, input: { threadId, fromInstanceId, toInstanceId, toModel, ...step } },
      { signal: controller.signal },
    );
    if (controller.signal.aborted) return undefined;
    return result._tag === "Success" ? result.value : null;
  }

  const preview = (includeEarlier: boolean) =>
    ask({ action: "preview", includeEarlier }).then((answer) => {
      if (answer === undefined) return;
      setPhase(
        answer?.status === "ready"
          ? { name: "ready", source: { ...answer, includeEarlier } }
          : answer?.status === "stale" || answer?.status === "blocked"
            ? refusal(answer)
            : { name: "unreadable" },
      );
    });

  async function generate(source: Source, model: DraftModel) {
    setPhase({ name: "generating", source });
    const answer = await ask({
      action: "generate",
      includeEarlier: source.includeEarlier,
      revision: source.revision,
      instanceId: model.instanceId,
      model: model.model,
      consent: true,
    });
    if (answer === undefined) return;
    if (answer?.status === "stale" || answer?.status === "blocked") {
      if (answer.status === "blocked" && answer.remedy && answer.revision === source.revision) {
        setPhase({ name: "ready", source, note: guidance[answer.remedy] });
      } else setPhase(refusal(answer));
    } else if (answer?.status === "generated" && answer.text?.trim()) {
      const { includeEarlier } = source;
      setPhase({ name: "review", source: { ...answer, includeEarlier }, text: answer.text });
    } else {
      setPhase({
        name: "ready",
        source,
        note: `${model.name} on ${model.account} did not write a summary. Nothing else was tried.`,
      });
    }
  }

  async function add(source: Source, text: string) {
    setPhase({ name: "validating", source, text });
    const answer = await ask({
      action: "validate",
      includeEarlier: source.includeEarlier,
      revision: source.revision,
    });
    if (answer === undefined) return;
    if (answer?.status === "stale" || answer?.status === "blocked") {
      setPhase(refusal(answer));
    } else if (answer?.status !== "ready" && answer?.status !== "generated") {
      setPhase({ name: "review", source, text, note: "Could not check the summary. Try again." });
    } else if (composerRef.current?.insertTextAtEnd(text, { ensureLeadingBoundary: true })) {
      added.current = true;
      onClose();
    } else {
      setPhase({
        name: "review",
        source,
        text,
        note: "The message box can't take text right now. Answer what it is asking, then try again.",
      });
    }
  }

  /** Drops whatever was previewed, running or written, and counts this scope afresh. */
  function changeScope(next: boolean) {
    setIncludeEarlier(next);
    setPhase({ name: "previewing" });
    void preview(next);
  }

  const open = useEffectEvent(() => void preview(includeEarlier));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server on open and stops the running request on close
  useEffect(() => {
    open();
    return () => pending.current?.abort();
  }, []);

  const empty = phase.name === "ready" && phase.source.count === 0;
  const reviewing = phase.name === "review" || phase.name === "validating";

  return (
    <Dialog
      open
      // A stray click outside must not throw away an edited summary.
      disablePointerDismissal={reviewing}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      {/* After adding, focus belongs in the message box, not back on the notice. */}
      <DialogPopup showCloseButton={false} finalFocus={() => !added.current}>
        <DialogHeader>
          <DialogTitle>Prepare a summary</DialogTitle>
          <DialogDescription>
            Optional. Switching to {destination.name} on {destination.account}. Your message sends
            as usual without this.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {(phase.name === "previewing" ||
            phase.name === "ready" ||
            phase.name === "generating") && (
            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                checked={includeEarlier}
                disabled={phase.name === "generating"}
                onCheckedChange={changeScope}
              />
              <span className="min-w-0">
                <span className="font-medium">Include earlier history</span>
                <span className="block text-muted-foreground">
                  For this summary only, include eligible saved messages and replies from when
                  memory was off or wasn’t recording. If This chat is unticked, those messages stay
                  out.
                </span>
              </span>
            </label>
          )}
          {phase.name === "ready" && phase.note && (
            <p role="alert" className="text-sm wrap-anywhere">
              {phase.note}
            </p>
          )}
          {phase.name === "previewing" && (
            <p role="status" className="text-muted-foreground text-sm">
              Checking what would be summarised…
            </p>
          )}
          {phase.name === "stale" && (
            <p role="alert" className="text-sm">
              The chat changed since this was checked. Nothing was added.
            </p>
          )}
          {phase.name === "blocked" && (
            <p role="alert" className="text-sm">
              {phase.remedy
                ? guidance[phase.remedy]
                : "A summary can't be prepared for this chat any more."}{" "}
              Nothing was added.
            </p>
          )}
          {phase.name === "unreadable" && (
            <p role="alert" className="text-sm">
              Could not check what would be summarised.
            </p>
          )}
          {empty && (
            <p role="status" className="text-sm wrap-anywhere">
              There is nothing to summarise with this choice. {phase.source.scope}
            </p>
          )}
          {"source" in phase && phase.source.count > 0 && (
            <div className="space-y-1 text-sm wrap-anywhere">
              {phase.source.warning && (
                <p role="status" className="font-medium">
                  {phase.source.warning}
                </p>
              )}
              <details key={phase.source.revision}>
                <summary className="cursor-pointer">
                  {countLabel(phase.source.count, "message")} · What’s included
                </summary>
                <p className="text-muted-foreground">{phase.source.scope}</p>
              </details>
            </div>
          )}
          {phase.name === "ready" && (
            <details aria-label="Memory after the switch" className="space-y-1 text-sm">
              <summary className="cursor-pointer font-medium">Memory after the switch</summary>
              <p className="text-muted-foreground">
                Layered, the default, keeps provider memory and adds Banneret notes. Banneret-only
                is set per workspace on this machine, from the next provider session, and can turn
                learned memory off only for Claude and Codex. Instruction files still load. Nothing
                changes here.
              </p>
              <Button
                variant="link"
                size="xs"
                onClick={() => {
                  onClose();
                  void navigate({ to: "/settings/memory", search: { machine: environmentId } });
                }}
              >
                Memory settings
              </Button>
            </details>
          )}
          {(phase.name === "ready" || phase.name === "generating") && !empty && (
            <>
              <fieldset className="space-y-2" disabled={phase.name === "generating"}>
                <legend className="mb-2 font-medium text-sm">Write it with</legend>
                <RadioGroup
                  aria-label="Write it with"
                  disabled={phase.name === "generating"}
                  value={choice}
                  onValueChange={(value) => {
                    setChoice(value as typeof choice);
                    setPhase({ name: "ready", source: phase.source });
                  }}
                >
                  <ModelChoice value="current" title="Current model" model={current} />
                  <ModelChoice value="target" title="Target model" model={destination} />
                  <label className="flex items-start gap-2 text-sm">
                    <Radio value="other" disabled={others.length === 0} className="mt-0.5" />
                    <span className="font-medium">
                      {others.length === 0 ? "No other model is ready" : "Choose another…"}
                    </span>
                  </label>
                </RadioGroup>
                {choice === "other" && (
                  <Select
                    items={others.map((model) => ({
                      value: model.key,
                      label: `${model.name} · ${model.account}`,
                    }))}
                    value={chosen?.key ?? null}
                    onValueChange={(value) => {
                      setOtherKey(value);
                      setPhase({ name: "ready", source: phase.source });
                    }}
                  >
                    <SelectTrigger aria-label="Another model">
                      <SelectValue placeholder="Choose a model" />
                    </SelectTrigger>
                    <SelectPopup>
                      {others.map((model) => (
                        <SelectItem key={model.key} value={model.key}>
                          {model.name} · {model.account}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                )}
              </fieldset>
              {chosen?.problem ? (
                <p role="alert" className="text-sm wrap-anywhere">
                  {chosen.name} on {chosen.account} {chosen.problem}. Choose another model.
                </p>
              ) : chosen ? (
                <div className="space-y-1 text-sm wrap-anywhere">
                  <p>
                    Generate sends that history to {chosen.name} on {chosen.account} and uses that
                    account's quota.
                  </p>
                  <p className="text-muted-foreground">
                    {chosen.plan && <>{chosen.plan} · </>}
                    {chosen.usage || "Usage isn't reported for this account."}
                  </p>
                  {chosen.email && (
                    <RedactedSensitiveText
                      key={chosen.key}
                      value={chosen.email}
                      ariaLabel="Show or hide the account email"
                      revealTooltip="Show email"
                      hideTooltip="Hide email"
                    />
                  )}
                </div>
              ) : null}
              {phase.name === "generating" && (
                <p role="status" className="text-muted-foreground text-sm">
                  Writing the summary…
                </p>
              )}
            </>
          )}
          {reviewing && (
            <>
              <label className="block space-y-2 text-sm">
                <span className="font-medium">Summary</span>
                <Textarea
                  rows={6}
                  value={phase.text}
                  readOnly={phase.name === "validating"}
                  onChange={(event) =>
                    setPhase({
                      name: "review",
                      source: phase.source,
                      text: event.currentTarget.value,
                    })
                  }
                />
              </label>
              <p className="text-muted-foreground text-sm">
                Edit it first if you like. It is added after your draft and is not sent.
              </p>
              {phase.note && (
                <p role="alert" className="text-sm">
                  {phase.note}
                </p>
              )}
            </>
          )}
        </DialogPanel>
        <DialogFooter>
          {phase.name === "generating" ? (
            <Button
              variant="outline"
              onClick={() => {
                pending.current?.abort();
                setPhase({
                  name: "ready",
                  source: phase.source,
                  note: "Cancelled. The account may already have used some quota.",
                });
              }}
            >
              Cancel generation
            </Button>
          ) : (
            <Button variant="outline" onClick={onClose}>
              {phase.name === "blocked" ? "Close" : "Cancel"}
            </Button>
          )}
          {(phase.name === "stale" ||
            phase.name === "unreadable" ||
            (phase.name === "blocked" && phase.remedy)) && (
            <Button
              onClick={() => {
                setPhase({ name: "previewing" });
                void preview(includeEarlier);
              }}
            >
              Check again
            </Button>
          )}
          {(phase.name === "ready" || phase.name === "generating") && !empty && (
            <Button
              disabled={phase.name === "generating" || !chosen || chosen.problem !== null}
              onClick={() => chosen && void generate(phase.source, chosen)}
            >
              {phase.name === "ready" && phase.note ? "Try again" : "Generate summary"}
            </Button>
          )}
          {reviewing && (
            <>
              <Button
                variant="outline"
                disabled={phase.name === "validating"}
                onClick={() => changeScope(includeEarlier)}
              >
                Start over
              </Button>
              <Button
                disabled={phase.name === "validating" || !phase.text.trim()}
                onClick={() => void add(phase.source, phase.text)}
              >
                Add to message
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
