// Banneret Hub: Settings → Memory models. An ordered list of small models that keep memory tidy in the
// background: the first that can answer does the work, and the chat's own model never stands in. The list
// belongs to this machine, because sign-ins and local models do. Only a verified person changes it; the
// server refuses anyone else (docs/hub/prd/PRD-MEM-memory-parity.md, S14-S19).
import type {
  EnvironmentId,
  MemoryModelEntry,
  MemoryModelInput,
  MemoryModelsView,
} from "@t3tools/contracts";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { SettingsRow } from "../../components/settings/settingsLayout";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Switch } from "../../components/ui/switch";
import { useEnvironmentProviders } from "../../state/environments";
import { formatFullTimestamp } from "../../timestampFormat";
import { moveUp, removeAt } from "../usageGuard/logic";
import { useChatRead } from "../chat/client";
import { callModels, useVerifiedPerson } from "./client";
import { fallbackLine, inputs, MEMORY_WORK, moveDown, statusWord } from "./logic";

const selectClass =
  "h-8 min-w-0 max-w-full rounded-md border border-input bg-background px-2 text-sm disabled:opacity-50";

function useModels(environmentId: EnvironmentId) {
  const [saved, setSaved] = useState<MemoryModelsView>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const read = useChatRead(async () => {
    const reply = await callModels(environmentId, { kind: "read" });
    if (!reply.ok) throw new Error(reply.message);
    return reply.value;
  }, environmentId);
  async function save(change: {
    readonly entries: ReadonlyArray<MemoryModelInput>;
    readonly sameProviderOnly: boolean;
  }) {
    setSaving(true);
    const reply = await callModels(environmentId, {
      kind: "set",
      entries: inputs(change.entries),
      sameProviderOnly: change.sameProviderOnly,
    });
    if (reply.ok) {
      setSaved(reply.value);
      setError(undefined);
    } else setError(reply.message);
    setSaving(false);
  }
  return {
    view: saved ?? read.value,
    failed: read.error !== undefined && saved === undefined,
    error,
    saving,
    save,
  };
}

function StatusBadge({ status }: { status: MemoryModelEntry["status"] }) {
  return (
    <Badge
      size="sm"
      variant={
        status === "active"
          ? "success"
          : status === "unavailable"
            ? "error"
            : status === "skipped"
              ? "warning"
              : "outline"
      }
    >
      {statusWord(status)}
    </Badge>
  );
}

function AddModel(props: {
  readonly environmentId: EnvironmentId;
  readonly entries: ReadonlyArray<MemoryModelEntry>;
  readonly busy: boolean;
  readonly onAdd: (entry: MemoryModelInput) => void;
}) {
  const providers = (useEnvironmentProviders().get(props.environmentId) ?? []).filter(
    (provider) => provider.enabled && provider.installed,
  );
  const [instance, setInstance] = useState("");
  const [model, setModel] = useState("");
  const [local, setLocal] = useState(false);
  const taken = props.entries.some((e) => e.instanceId === instance && e.model === model);
  return (
    <form
      aria-label="Add a memory model"
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!instance || !model || taken) return;
        props.onAdd({ instanceId: instance as MemoryModelInput["instanceId"], model, local });
        setModel("");
        setLocal(false);
      }}
    >
      <select
        aria-label="Provider for the new memory model"
        value={instance}
        onChange={(event) => {
          setInstance(event.target.value);
          setModel("");
        }}
        className={selectClass}
      >
        <option value="">Provider…</option>
        {providers.map((provider) => (
          <option key={provider.instanceId} value={provider.instanceId}>
            {provider.displayName ?? provider.driver}
          </option>
        ))}
      </select>
      <select
        aria-label="New memory model"
        value={model}
        disabled={!instance}
        onChange={(event) => setModel(event.target.value)}
        className={selectClass}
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
      <label className="flex items-center gap-1.5 text-muted-foreground text-xs">
        <input
          type="checkbox"
          checked={local}
          onChange={(event) => setLocal(event.target.checked)}
          className="size-3.5"
        />
        Runs on this machine
      </label>
      <Button
        size="sm"
        variant="outline"
        type="submit"
        disabled={!instance || !model || taken || props.busy}
      >
        <PlusIcon aria-hidden />
        Add model
      </Button>
    </form>
  );
}

export function MemoryModelsSettings(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const { environmentId, label } = props;
  const person = useVerifiedPerson(environmentId);
  const { view, failed, error, saving, save } = useModels(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  if (failed)
    return (
      <p role="alert" className="px-3 text-destructive-foreground text-xs sm:px-4">
        Could not read the memory models on {label}.
      </p>
    );
  if (!view) return null;
  const nameOf = (id: string) => view.entries.find((entry) => entry.id === id)?.model ?? id;
  const instanceName = (entry: MemoryModelEntry) =>
    providers.find((provider) => provider.instanceId === entry.instanceId)?.displayName ??
    entry.instanceId;
  const active = view.entries.find((entry) => entry.id === view.active);
  const change = (entries: ReadonlyArray<MemoryModelInput>) =>
    void save({ entries, sameProviderOnly: view.sameProviderOnly });
  return (
    <div className="px-3 py-2 sm:px-4">
      <section
        aria-label={`Memory models on ${label}`}
        className="grid max-w-xl gap-3 rounded-xl border border-border bg-card p-3 text-sm"
      >
        <header>
          <h3 className="font-medium">Memory models on {label}</h3>
          <p className="mt-1 text-muted-foreground text-xs leading-4">
            Small models that keep memory tidy in the background. The list runs top to bottom: when
            one cannot answer, the next one is used. Your chat's own model is never used for this
            work. This list is for this machine, because sign-ins and local models belong to a
            machine.
          </p>
        </header>
        <dl aria-label="Right now" className="grid gap-2 text-xs sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">Answering now</dt>
            <dd className="font-medium text-sm">{active ? active.model : "No model"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Last fallback</dt>
            <dd>
              {view.lastFallback ? (
                <>
                  <span className="block font-medium text-sm">
                    {formatFullTimestamp(view.lastFallback.at, "locale")}
                  </span>
                  <span className="text-muted-foreground">
                    {fallbackLine(view.lastFallback, nameOf)}
                  </span>
                </>
              ) : (
                <span className="text-muted-foreground">None yet</span>
              )}
            </dd>
          </div>
        </dl>
        {view.entries.length === 0 ? (
          <p className="rounded-md border border-dashed border-border p-2 text-muted-foreground text-xs">
            No model in the list. Memory work that needs a model is skipped until one is added.
          </p>
        ) : (
          <ol aria-label="Memory models" className="grid gap-1">
            {view.entries.map((entry, index) => (
              <li
                key={entry.id}
                className="grid gap-1 rounded-md border border-border px-2 py-1.5"
                data-memory-model-status={entry.status}
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="w-4 text-muted-foreground text-xs">{index + 1}</span>
                  <span className="min-w-0 flex-1 basis-40 truncate">
                    <span className="font-medium">{entry.model}</span>
                    <span className="text-muted-foreground text-xs"> · {instanceName(entry)}</span>
                  </span>
                  {entry.local && <Badge size="sm">Runs on this machine</Badge>}
                  <StatusBadge status={entry.status} />
                  {person && (
                    <span className="flex gap-1">
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Move ${entry.model} up`}
                        disabled={index === 0 || saving}
                        onClick={() => change(moveUp(view.entries, index))}
                      >
                        <ArrowUpIcon aria-hidden />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Move ${entry.model} down`}
                        disabled={index === view.entries.length - 1 || saving}
                        onClick={() => change(moveDown(view.entries, index))}
                      >
                        <ArrowDownIcon aria-hidden />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`Remove ${entry.model}`}
                        disabled={saving}
                        onClick={() => change(removeAt(view.entries, index))}
                      >
                        <XIcon aria-hidden />
                      </Button>
                    </span>
                  )}
                </div>
                {entry.reason && (
                  <p className="ps-6 text-muted-foreground text-xs leading-4">{entry.reason}</p>
                )}
              </li>
            ))}
          </ol>
        )}
        {person && (
          <AddModel
            environmentId={environmentId}
            entries={view.entries}
            busy={saving}
            onAdd={(added) => change([...view.entries, added])}
          />
        )}
        <SettingsRow
          title="Same provider only"
          description={
            view.sameProviderOnly
              ? "A chat's text only goes to a model from the chat's own provider. Local models count as allowed because nothing leaves this machine."
              : "Off: every entry in the list may be used, so adding a model here is your permission to send chat text to its provider."
          }
          control={
            <Switch
              aria-label="Same provider only"
              checked={view.sameProviderOnly}
              disabled={!person || saving}
              onCheckedChange={(next) =>
                void save({ entries: view.entries, sameProviderOnly: next })
              }
            />
          }
        />
        {view.warning && (
          <p
            role="status"
            data-memory-models-warning
            className="flex items-start gap-2 rounded-md bg-warning/15 p-2 text-warning-foreground text-xs leading-4"
          >
            <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>{view.warning.text}</span>
          </p>
        )}
        <p className="text-muted-foreground text-xs leading-4">
          If no entry can answer, the memory work is skipped and a memory warning says so.
        </p>
        <p className="text-muted-foreground text-xs leading-4">
          What these models do: {MEMORY_WORK.join(", ").toLowerCase()}.
        </p>
        {!person && (
          <p className="text-muted-foreground text-xs leading-4">
            Only a person can change this list, from their own device.
          </p>
        )}
        {error && (
          <p role="alert" className="text-destructive-foreground text-xs">
            {error}
          </p>
        )}
      </section>
    </div>
  );
}
