// Banneret Hub: the Take dialog's three choices. Send to my orchestrator, Start working here (where, model, and what
// opens) and Just claim it. The one used last opens selected and says so. The machine is the dialog's own machine
// picker above, so a chat is only ever started on the machine that takes the task.
import type { EnvironmentId, ModelSelection, ProjectId, ServerSettings } from "@t3tools/contracts";
import { FlagIcon, PlayIcon, SendIcon } from "lucide-react";
import { type KeyboardEvent, useId, useState } from "react";

import { ProviderModelPicker } from "../components/chat/ProviderModelPicker";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { cn } from "../lib/utils";
import { getCustomModelOptionsByInstance } from "../modelSelection";
import { providerInstanceEntriesFor } from "../providerInstances";
import { useProjects } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../state/server";
import { resolveNewThreadModel } from "./newThreadModel";
import {
  TAKE_KINDS,
  TAKE_WORDS,
  validFolderName,
  whatOpens,
  type TakeDraft,
  type TakeKind,
} from "./takeChoice.logic";
import { isWorkspaceScratch } from "./workspaces.logic";

const ICONS = {
  send_to_orchestrator: SendIcon,
  start_here: PlayIcon,
  claim_only: FlagIcon,
} as const;
const NEW_FOLDER = "__new__";

function TakeModel(props: {
  readonly environmentId: EnvironmentId;
  readonly value: ModelSelection | null;
  readonly projectId: string;
  readonly onChange: (model: ModelSelection) => void;
}) {
  const providers = useEnvironmentProviders().get(props.environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const settings = useEnvironmentSettings(props.environmentId);
  const [now] = useState(() => Date.now());
  const fresh = resolveNewThreadModel({
    providers,
    settings: settings as ServerSettings,
    projectId: (props.projectId || "scratch") as ProjectId,
    now,
  });
  const shown = props.value ?? fresh;
  if (shown === null)
    return (
      <span className="text-muted-foreground text-xs">No model is available on this machine.</span>
    );
  return (
    <ProviderModelPicker
      environmentId={props.environmentId}
      activeInstanceId={shown.instanceId}
      model={shown.model}
      lockedProvider={null}
      instanceEntries={providerInstanceEntriesFor(providers, settings, null)}
      modelOptionsByInstance={getCustomModelOptionsByInstance(
        settings,
        providers,
        shown.instanceId,
        shown.model,
      )}
      triggerAriaLabel="Model"
      triggerClassName="w-full"
      onInstanceModelChange={(instanceId, model) =>
        props.onChange({ instanceId, model } as ModelSelection)
      }
    />
  );
}

export function TakeChoiceFields(props: {
  readonly draft: TakeDraft;
  readonly onChange: (draft: TakeDraft) => void;
  /** The choice used last in this workspace, tagged so the person sees why it is selected. */
  readonly last: TakeKind | null;
  /** Whether the workspace offers an orchestrator to send to. */
  readonly sendOffered: boolean;
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
  readonly workspaceName: string | null;
  /** The branch the hand-off names, when it names one. */
  readonly branch: string | null;
  readonly disabled?: boolean;
}) {
  const { draft } = props;
  const id = useId();
  const projects = useProjects()
    .filter(
      (project) => project.environmentId === props.environmentId && !isWorkspaceScratch(project),
    )
    .toSorted((a, b) => a.title.localeCompare(b.title));
  const kinds = TAKE_KINDS.filter((kind) => kind !== "send_to_orchestrator" || props.sendOffered);
  const { place } = draft;
  // One radio is in the tab order, the selected one; the arrow keys move the choice and the focus together.
  const tabbable = kinds.includes(draft.kind) ? draft.kind : kinds[0];
  const onRadioKey = (event: KeyboardEvent<HTMLButtonElement>, from: TakeKind) => {
    const step =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? 1
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? -1
          : null;
    const next =
      event.key === "Home"
        ? kinds[0]
        : event.key === "End"
          ? kinds.at(-1)
          : step === null
            ? undefined
            : kinds[(kinds.indexOf(from) + step + kinds.length) % kinds.length];
    if (next === undefined) return;
    event.preventDefault();
    props.onChange({ ...draft, kind: next });
    event.currentTarget
      .closest('[role="radiogroup"]')
      ?.querySelector<HTMLButtonElement>(`[data-take-radio="${next}"]`)
      ?.focus();
  };
  const where =
    place.kind === "project"
      ? (projects.find((project) => project.id === place.projectId)?.title ?? "the chosen project")
      : "a new folder";
  return (
    <fieldset className="grid gap-2" disabled={props.disabled}>
      <legend className="sr-only">What to do with the task</legend>
      <div role="radiogroup" aria-label="What to do with the task" className="grid gap-2">
        {kinds.map((kind) => {
          const Icon = ICONS[kind];
          const on = draft.kind === kind;
          return (
            <div
              key={kind}
              data-take-choice={kind}
              className={cn("rounded-lg border bg-card", on && "border-primary bg-primary/3")}
            >
              <button
                type="button"
                role="radio"
                aria-checked={on}
                data-take-radio={kind}
                tabIndex={kind === tabbable ? 0 : -1}
                onClick={() => props.onChange({ ...draft, kind })}
                onKeyDown={(event) => onRadioKey(event, kind)}
                className="flex w-full cursor-pointer items-start gap-2.5 px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
              >
                <span
                  aria-hidden
                  className={cn(
                    "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border-2",
                    on ? "border-primary" : "border-muted-foreground",
                  )}
                >
                  {on ? <span className="size-2 rounded-full bg-primary" /> : null}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2 font-medium text-sm">
                    <Icon aria-hidden className="size-3.5 text-muted-foreground" />
                    {TAKE_WORDS[kind].title}
                    {props.last === kind ? (
                      <span className="rounded bg-muted px-1.5 font-medium text-2xs text-muted-foreground">
                        Last used
                      </span>
                    ) : null}
                  </span>
                  <span className="text-muted-foreground text-xs leading-4">
                    {TAKE_WORDS[kind].text}
                  </span>
                </span>
              </button>
              {kind === "start_here" && on ? (
                <div className="grid gap-3 px-3 pb-3 pl-9">
                  <label
                    className="grid gap-1 text-muted-foreground text-xs"
                    htmlFor={`${id}-where`}
                  >
                    Where
                    <select
                      id={`${id}-where`}
                      aria-label="Where"
                      className="rounded-md border bg-background px-2 py-1.5 text-foreground text-sm"
                      value={draft.place.kind === "project" ? draft.place.projectId : NEW_FOLDER}
                      onChange={(event) =>
                        props.onChange({
                          ...draft,
                          place:
                            event.currentTarget.value === NEW_FOLDER
                              ? { kind: "new_folder", name: "" }
                              : { kind: "project", projectId: event.currentTarget.value },
                        })
                      }
                    >
                      <option value="" disabled>
                        Choose a project or folder…
                      </option>
                      {projects.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.title}
                        </option>
                      ))}
                      <option value={NEW_FOLDER}>New folder…</option>
                    </select>
                  </label>
                  {draft.place.kind === "new_folder" ? (
                    <label className="grid gap-1 text-muted-foreground text-xs">
                      Folder name
                      <input
                        aria-label="Folder name"
                        aria-invalid={draft.place.name !== "" && !validFolderName(draft.place.name)}
                        className="rounded-md border bg-background px-2 py-1.5 text-foreground text-sm"
                        value={draft.place.name}
                        onChange={(event) =>
                          props.onChange({
                            ...draft,
                            place: { kind: "new_folder", name: event.currentTarget.value },
                          })
                        }
                      />
                      <span>Made on {props.machineLabel}, in its folder for new projects.</span>
                    </label>
                  ) : null}
                  <div className="grid gap-1 text-muted-foreground text-xs">
                    Model
                    <TakeModel
                      environmentId={props.environmentId}
                      value={draft.model}
                      projectId={draft.place.kind === "project" ? draft.place.projectId : ""}
                      onChange={(model) => props.onChange({ ...draft, model })}
                    />
                  </div>
                  <div className="rounded-md bg-muted/60 px-2.5 py-2 text-xs">
                    <p className="mb-1 font-semibold">What opens</p>
                    <ul className="list-disc pl-4 leading-4.5">
                      {whatOpens({ where, machine: props.machineLabel, branch: props.branch }).map(
                        (line) => (
                          <li key={line}>{line}</li>
                        ),
                      )}
                    </ul>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <p className="text-muted-foreground text-xs leading-4">
        Your last choice is remembered
        {props.workspaceName ? ` for ${props.workspaceName}` : ""} on this device. Nothing is sent
        to anyone.
      </p>
    </fieldset>
  );
}
