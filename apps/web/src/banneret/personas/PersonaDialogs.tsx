// Banneret Hub: the persona dialogs. Assume duty (with the model the session runs on), the hand-off
// note while on duty and at release, the reason for a decline, and a manager's edits.
import type {
  PersonaHubAction,
  PersonaHubBundle,
  PersonaHubDelegation,
  PersonaHubItem,
  PersonaHubModel,
  PersonaHubNote,
  PersonaHubResult,
  PersonaHubRule,
  PersonaHubSettings,
} from "@t3tools/contracts";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { useEnvironmentProviders } from "../../state/environments";
import type { RelayTarget } from "../enrolmentStore";
import {
  bundleTools,
  CHANGE_CONDITIONS,
  delegationDraft,
  delegationsFrom,
  dutyMachineLabel,
  EMPTY_NOTE,
  handlingLabel,
  isBundleSettings,
  machineModels,
  modelKey,
  modelLines,
  modelText,
  NOTE_FIELDS,
  refusalMessage,
  repositoryLines,
  requestTypeId,
  toolText,
  type DelegationDraft,
  watchMinutesTyped,
  type ModelChoice,
  type ToolDraft,
} from "./personas.logic";
import { runPersonaAction } from "./personasStore";

function Frame(props: { readonly onClose: () => void; readonly children: ReactNode }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">{props.children}</DialogPopup>
    </Dialog>
  );
}

function Problem(props: { readonly text: string | null }) {
  return props.text ? (
    <p role="alert" className="text-destructive-foreground text-sm">
      {props.text}
    </p>
  ) : null;
}

/** Runs a submit and keeps its refusal on screen. */
function useSubmit(action: () => Promise<PersonaHubResult>) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    const result = await action();
    setPending(false);
    setProblem(refusalMessage(result));
  };
  return { pending, problem, submit };
}

/** Assume duty, or start a personal chat: both begin a session on a model the persona allows. */
export function SessionDialog(props: {
  readonly target: RelayTarget;
  readonly item: PersonaHubItem;
  readonly kind: "assume" | "chat";
  readonly onClose: () => void;
  readonly onStart: (model: PersonaHubModel) => Promise<PersonaHubResult>;
}) {
  const title = props.kind === "assume" ? "Assume duty" : "Start personal chat";
  const providers = useEnvironmentProviders().get(props.target.environmentId);
  // Null until read; the persona's list when this person may read its settings, else this machine's.
  const [allowed, setAllowed] = useState<ReadonlyArray<PersonaHubModel> | null | undefined>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the persona's allowed models from the relay when the dialog opens
  useEffect(() => {
    let current = true;
    void runPersonaAction(props.target, { kind: "models", personaId: props.item.id }).then(
      (result) => {
        if (current) setAllowed(result.kind === "models" ? result.models : null);
      },
    );
    return () => {
      current = false;
    };
  }, [props.target, props.item.id]);
  const choices: ReadonlyArray<ModelChoice> =
    allowed === undefined
      ? []
      : allowed === null
        ? machineModels(providers ?? [])
        : allowed.map((model) => ({ model, label: `${model.provider} · ${model.id}` }));
  const [chosen, setChosen] = useState<string | null>(null);
  const selected = choices.find(({ model }) => modelKey(model) === chosen) ?? choices[0];
  const { pending, problem, submit } = useSubmit(() =>
    selected ? props.onStart(selected.model) : Promise.resolve({ kind: "modelNotAllowed" }),
  );
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {props.kind === "assume"
              ? `You run ${props.item.name}'s company work from this machine until you release it.`
              : `A private chat with ${props.item.name} on your own provider usage. Only you can read it.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label>Model</Label>
              {allowed === undefined ? (
                <p className="text-muted-foreground text-sm">Loading the allowed models…</p>
              ) : choices.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  Set up a provider on this machine first.
                </p>
              ) : (
                <Select
                  value={selected ? modelKey(selected.model) : null}
                  onValueChange={setChosen}
                >
                  <SelectTrigger aria-label="Model">{selected?.label}</SelectTrigger>
                  <SelectPopup>
                    {choices.map(({ model, label }) => (
                      <SelectItem key={modelKey(model)} value={modelKey(model)}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              )}
            </div>
            <Problem text={problem} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || !selected}>
            {title}
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

/** The consent step before one reply of a personal chat becomes a persona report. */
export function ShareDialog(props: {
  readonly onClose: () => void;
  readonly onShare: () => Promise<PersonaHubResult>;
}) {
  const { pending, problem, submit } = useSubmit(props.onShare);
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>Share to persona reports</DialogTitle>
          <DialogDescription>
            People with access to persona reports will see the reply and your name.
          </DialogDescription>
        </DialogHeader>
        {problem && (
          <DialogPanel>
            <Problem text={problem} />
          </DialogPanel>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            Share report
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

/** A note the person wants the persona to remember for everyone, once a manager approves it. */
export function MemoryDialog(props: {
  readonly onClose: () => void;
  readonly onPropose: (text: string) => Promise<PersonaHubResult>;
}) {
  const [text, setText] = useState("");
  const id = useId();
  const { pending, problem, submit } = useSubmit(() => props.onPropose(text));
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>Propose a memory note</DialogTitle>
          <DialogDescription>
            A persona manager sees the note and your name, and decides whether everyone gets it.
            Until then, and if they keep it private, only your own chats use it.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={id}>Note</Label>
            <Textarea
              id={id}
              value={text}
              maxLength={4000}
              onChange={(event) => setText(event.target.value)}
            />
            {problem && <Problem text={problem} />}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || !text.trim()}>
            Propose note
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

/** Editing the note on duty, or reviewing it at release: the next holder starts from it. */
export function NoteDialog(props: {
  readonly release: boolean;
  readonly note: PersonaHubNote | undefined;
  readonly onClose: () => void;
  readonly onSave: (note: PersonaHubNote) => Promise<PersonaHubResult>;
}) {
  const [note, setNote] = useState(props.note ?? EMPTY_NOTE);
  const id = useId();
  const { pending, problem, submit } = useSubmit(() => props.onSave(note));
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>{props.release ? "Release duty" : "Edit hand-off note"}</DialogTitle>
          <DialogDescription>
            {props.release
              ? "Check the note. The next person on duty starts from it, and unfinished work goes back to the queue."
              : "The next person on duty starts from this note."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            {NOTE_FIELDS.map(([key, label]) => (
              <div key={key} className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-${key}`}>{label}</Label>
                <Textarea
                  id={`${id}-${key}`}
                  value={note[key]}
                  maxLength={4000}
                  onChange={(event) => setNote({ ...note, [key]: event.target.value })}
                />
              </div>
            ))}
            <Problem text={problem} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            {props.release ? "Release duty" : "Save note"}
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

/** Which repositories the persona may work in, one per line. */
export function ScopeDialog(props: {
  readonly repositories: ReadonlyArray<string>;
  readonly onClose: () => void;
  readonly onSave: (repositories: ReadonlyArray<string>) => Promise<PersonaHubResult>;
}) {
  const [text, setText] = useState(props.repositories.join("\n"));
  const id = useId();
  const { pending, problem, submit } = useSubmit(() => props.onSave(repositoryLines(text)));
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>Repository access</DialogTitle>
          <DialogDescription>
            One repository per line, for example github.com/example-org/app.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-repositories`}>Repositories</Label>
              <Textarea
                id={`${id}-repositories`}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </div>
            <Problem text={problem} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            Save scope
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

export function NameDialog(props: {
  readonly name: string;
  readonly onClose: () => void;
  readonly onSave: (name: string) => Promise<PersonaHubResult>;
}) {
  const [name, setName] = useState(props.name);
  const id = useId();
  const { pending, problem, submit } = useSubmit(() => props.onSave(name.trim()));
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>Persona name</DialogTitle>
          <DialogDescription>Everyone in the company sees this name.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-name`}>Name</Label>
              <Input
                id={`${id}-name`}
                value={name}
                maxLength={100}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <Problem text={problem} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || !name.trim()}>
            Save name
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

/** The allowed models, lowest tier first. The list cannot be shorter than the minimum tier. */
export function ModelsDialog(props: {
  readonly models: ReadonlyArray<PersonaHubModel>;
  readonly minimumTier: number | null;
  readonly onClose: () => void;
  readonly onSave: (models: ReadonlyArray<PersonaHubModel>) => Promise<PersonaHubResult>;
}) {
  const [text, setText] = useState(modelText(props.models));
  const id = useId();
  const models = modelLines(text);
  const tooShort = models !== null && (props.minimumTier ?? 0) > models.length;
  const { pending, problem, submit } = useSubmit(() =>
    models ? props.onSave(models) : Promise.resolve({ kind: "invalid" }),
  );
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>Allowed models</DialogTitle>
          <DialogDescription>
            One per line as provider/model, lowest tier first, for example codex/model-name. With
            none listed, any model is allowed.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-models`}>Models</Label>
              <Textarea
                id={`${id}-models`}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </div>
            <Problem
              text={
                models === null
                  ? "Write each line as provider/model."
                  : tooShort
                    ? `The minimum tier is ${props.minimumTier}. List that many models, or lower the tier first.`
                    : problem
              }
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || models === null || tooShort}>
            Save models
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

type BundleEdit = Extract<PersonaHubAction, { kind: "saveBundle" }>;

/** What one bundle version holds, read only. */
export function BundleContent({ bundle }: { readonly bundle: PersonaHubBundle }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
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
        <pre className="overflow-x-auto text-muted-foreground text-xs">{bundle.settings}</pre>
      )}
    </div>
  );
}

/** An earlier version, to read before restoring it. */
export function VersionDialog(props: {
  readonly target: RelayTarget;
  readonly personaId: string;
  readonly bundleHash: string;
  readonly version: number;
  readonly onClose: () => void;
  readonly onRestore: () => Promise<PersonaHubResult>;
}) {
  const { environmentId, relayOrigin } = props.target;
  const { personaId, bundleHash } = props;
  const [read, setRead] = useState<PersonaHubResult | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads this version from the relay when the dialog opens
  useEffect(() => {
    let current = true;
    void runPersonaAction(
      { environmentId, relayOrigin },
      { kind: "bundleVersion", personaId, bundleHash },
    ).then((result) => {
      if (current) setRead(result);
    });
    return () => {
      current = false;
    };
  }, [environmentId, relayOrigin, personaId, bundleHash]);
  const bundle = read?.kind === "bundleVersion" ? read.bundle : null;
  const { pending, problem, submit } = useSubmit(props.onRestore);
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>Version {props.version}</DialogTitle>
          <DialogDescription>
            Restoring copies it into a new version, which waits for approval.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            {bundle ? (
              <BundleContent bundle={bundle} />
            ) : read ? (
              <Problem text={refusalMessage(read)} />
            ) : (
              <p className="text-muted-foreground text-sm">Loading…</p>
            )}
            <Problem text={problem} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || !bundle}>
            Restore this version
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

/** A key for a new row of an editable list, unused by the rows there. */
const nextKey = (rows: ReadonlyArray<{ readonly key: number }>) =>
  1 + Math.max(-1, ...rows.map((row) => row.key));

/** The whole bundle. Saving makes a new version, which waits for approval. */
export function BundleDialog(props: {
  readonly bundle: NonNullable<PersonaHubSettings["bundle"]>;
  readonly onClose: () => void;
  readonly onSave: (
    edit: Pick<BundleEdit, "baseHash" | "instructions" | "skills" | "tools" | "settings">,
  ) => Promise<PersonaHubResult>;
}) {
  // The version this edit started from, even if the screen behind reads a newer one.
  const [baseHash] = useState(props.bundle.hash);
  const [instructions, setInstructions] = useState(props.bundle.instructions);
  const [skills, setSkills] = useState(() =>
    props.bundle.skills.map((skill, key) => ({ ...skill, key })),
  );
  const [drafts, setDrafts] = useState<ReadonlyArray<ToolDraft & { readonly key: number }>>(() =>
    props.bundle.tools.map(({ name, repositoryAccess, permission = "" }, key) => ({
      key,
      name,
      repositoryAccess,
      permission,
    })),
  );
  const [settings, setSettings] = useState(props.bundle.settings);
  const id = useId();
  const tools = bundleTools(drafts);
  const names = drafts.map((t) => t.name.trim()).filter(Boolean);
  const repeated = new Set(names).size < names.length;
  const settingsValid = isBundleSettings(settings);
  const complete =
    instructions.trim() !== "" &&
    skills.every((s) => s.name.trim() && s.text.trim()) &&
    tools !== null &&
    settingsValid;
  const change = (key: number, field: "name" | "text", value: string) =>
    setSkills(skills.map((s) => (s.key === key ? { ...s, [field]: value } : s)));
  const changeTool = (key: number, edit: Partial<ToolDraft>) =>
    setDrafts(drafts.map((t) => (t.key === key ? { ...t, ...edit } : t)));
  const { pending, problem, submit } = useSubmit(() =>
    tools === null
      ? Promise.resolve({ kind: "invalid" })
      : props.onSave({
          baseHash,
          instructions,
          skills: skills.map(({ name, text }) => ({ name: name.trim(), text })),
          tools,
          settings,
        }),
  );
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>Edit bundle</DialogTitle>
          <DialogDescription>
            Saving makes a new version. The persona uses it once a manager approves it.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-instructions`}>Instructions</Label>
              <Textarea
                id={`${id}-instructions`}
                value={instructions}
                maxLength={100_000}
                onChange={(event) => setInstructions(event.target.value)}
              />
            </div>
            {skills.map((skill, index) => (
              <div key={skill.key} className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-${skill.key}-name`}>Skill {index + 1}</Label>
                <Input
                  id={`${id}-${skill.key}-name`}
                  value={skill.name}
                  maxLength={100}
                  placeholder="Name"
                  onChange={(event) => change(skill.key, "name", event.target.value)}
                />
                <Textarea
                  aria-label={`Skill ${index + 1} text`}
                  value={skill.text}
                  maxLength={100_000}
                  onChange={(event) => change(skill.key, "text", event.target.value)}
                />
                <Button
                  className="self-start"
                  size="sm"
                  variant="ghost"
                  onClick={() => setSkills(skills.filter((s) => s.key !== skill.key))}
                >
                  Remove skill {index + 1}
                </Button>
              </div>
            ))}
            <Button
              className="self-start"
              size="sm"
              variant="outline"
              disabled={skills.length >= 50}
              onClick={() => setSkills([...skills, { key: nextKey(skills), name: "", text: "" }])}
            >
              Add skill
            </Button>
            {drafts.map((tool, index) => (
              <div key={tool.key} className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-tool-${tool.key}`}>Tool {index + 1}</Label>
                <Input
                  id={`${id}-tool-${tool.key}`}
                  value={tool.name}
                  maxLength={200}
                  placeholder="banneret_needs_you"
                  onChange={(event) => changeTool(tool.key, { name: event.target.value })}
                />
                <Input
                  aria-label={`Tool ${index + 1} permission`}
                  value={tool.permission}
                  maxLength={100}
                  placeholder="Permission the person needs (optional)"
                  onChange={(event) => changeTool(tool.key, { permission: event.target.value })}
                />
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    aria-label={`Tool ${index + 1} works on a repository`}
                    checked={tool.repositoryAccess}
                    onCheckedChange={(checked) =>
                      changeTool(tool.key, { repositoryAccess: checked === true })
                    }
                  />
                  Works on a repository
                </label>
                <Button
                  className="self-start"
                  size="sm"
                  variant="ghost"
                  onClick={() => setDrafts(drafts.filter((t) => t.key !== tool.key))}
                >
                  Remove tool {index + 1}
                </Button>
              </div>
            ))}
            {repeated && <Problem text="Two tools have the same name." />}
            <Button
              className="self-start"
              size="sm"
              variant="outline"
              disabled={drafts.length >= 200}
              onClick={() =>
                setDrafts([
                  ...drafts,
                  { key: nextKey(drafts), name: "", repositoryAccess: false, permission: "" },
                ])
              }
            >
              Add tool
            </Button>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-settings`}>Settings (JSON)</Label>
              <Textarea
                id={`${id}-settings`}
                value={settings}
                maxLength={100_000}
                placeholder={'{ "maxReviewRounds": 2 }'}
                onChange={(event) => setSettings(event.target.value)}
              />
              {!settingsValid && (
                <Problem text='Write the settings as one JSON object, such as { "maxReviewRounds": 2 }.' />
              )}
            </div>
            <Problem text={problem} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || !complete}>
            Save new version
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

type DutyEdit = Pick<
  Extract<PersonaHubAction, { kind: "saveDutySettings" }>,
  "baseHash" | "watchMinutes" | "runsOn"
>;

/** The two settings the duty loop reads: how often it checks, and which machines do the work. */
export function DutyDialog(props: {
  readonly hash: string;
  readonly duty: NonNullable<NonNullable<PersonaHubSettings["bundle"]>["duty"]>;
  readonly onClose: () => void;
  readonly onSave: (edit: DutyEdit) => Promise<PersonaHubResult>;
}) {
  // The version this edit started from, even if the screen behind reads a newer one.
  const [baseHash] = useState(props.hash);
  const [minutes, setMinutes] = useState(String(props.duty.watchMinutes ?? ""));
  // A saved value this Hub does not know has no choice to show, so one has to be picked.
  const [runsOn, setRunsOn] = useState(props.duty.runsOn === "nowhere" ? null : props.duty.runsOn);
  const id = useId();
  const watchMinutes = watchMinutesTyped(minutes);
  const { pending, problem, submit } = useSubmit(() =>
    watchMinutes !== undefined && runsOn
      ? props.onSave({ baseHash, watchMinutes, runsOn })
      : Promise.resolve({ kind: "invalid" }),
  );
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>Duty loop</DialogTitle>
          <DialogDescription>
            Saving makes a new version. The persona uses it once a manager approves it.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-minutes`}>Minutes between scheduled checks</Label>
              <Input
                id={`${id}-minutes`}
                inputMode="numeric"
                value={minutes}
                placeholder="No scheduled check"
                onChange={(event) => setMinutes(event.target.value)}
              />
              <p className="text-muted-foreground text-xs">
                At least 15. Leave it empty for no scheduled check.
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-machine`}>Where work runs</Label>
              <Select
                value={runsOn}
                onValueChange={(value) => value && setRunsOn(value as DutyEdit["runsOn"])}
              >
                <SelectTrigger id={`${id}-machine`} aria-label="Where work runs">
                  {runsOn ? dutyMachineLabel[runsOn] : "Choose"}
                </SelectTrigger>
                <SelectPopup>
                  {(["any", "shared", "sandbox"] as const).map((value) => (
                    <SelectItem key={value} value={value}>
                      {dutyMachineLabel[value]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <p className="text-muted-foreground text-xs">
                The relay does not enforce this. The Hub that holds the duty follows it, so someone
                who controls that machine can get around it.
              </p>
            </div>
            <Problem
              text={watchMinutes === undefined ? "Write a whole number, 15 or more." : problem}
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || watchMinutes === undefined || !runsOn}>
            Save new version
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

export interface RoleChoice {
  readonly id: string;
  readonly name: string;
}

/** One rule: what happens to a request of one type from one role. */
export function RulesDialog(props: {
  readonly roles: ReadonlyArray<RoleChoice>;
  readonly onClose: () => void;
  readonly onSave: (rule: PersonaHubRule) => Promise<PersonaHubResult>;
}) {
  const [requestType, setRequestType] = useState("");
  const [role, setRole] = useState("");
  const [handling, setHandling] = useState<PersonaHubRule["handling"]>("approval");
  const id = useId();
  const chosenRole = role || (props.roles[0]?.id ?? "");
  const type = requestTypeId(requestType);
  const { pending, problem, submit } = useSubmit(() =>
    props.onSave({ requestType: type, role: chosenRole.trim(), handling }),
  );
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>Request rules</DialogTitle>
          <DialogDescription>
            A rule replaces human approval for one type of request from one role.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-type`}>Request type</Label>
              <Input
                id={`${id}-type`}
                value={requestType}
                placeholder="release-review"
                onChange={(event) => setRequestType(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-role`}>Requester role</Label>
              {props.roles.length === 0 ? (
                <Input
                  id={`${id}-role`}
                  value={role}
                  onChange={(event) => setRole(event.target.value)}
                />
              ) : (
                <Select value={chosenRole} onValueChange={(value) => setRole(value ?? "")}>
                  <SelectTrigger id={`${id}-role`} aria-label="Requester role">
                    {props.roles.find((entry) => entry.id === chosenRole)?.name}
                  </SelectTrigger>
                  <SelectPopup>
                    {props.roles.map((entry) => (
                      <SelectItem key={entry.id} value={entry.id}>
                        {entry.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-handling`}>Handling</Label>
              <Select
                value={handling}
                onValueChange={(value) => value && setHandling(value as PersonaHubRule["handling"])}
              >
                <SelectTrigger id={`${id}-handling`} aria-label="Handling">
                  {handlingLabel[handling]}
                </SelectTrigger>
                <SelectPopup>
                  {(["approval", "judge", "auto"] as const).map((value) => (
                    <SelectItem key={value} value={value}>
                      {handlingLabel[value]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <Problem text={problem} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || !type || !chosenRole.trim()}>
            Save rules
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

/** No role condition; not a possible role id. */
const ANY_ROLE = "*";

/** What the persona may grant to a requester's agent, and when. */
export function DelegationDialog(props: {
  readonly delegations: ReadonlyArray<PersonaHubDelegation>;
  readonly roles: ReadonlyArray<RoleChoice>;
  readonly onClose: () => void;
  readonly onSave: (delegations: ReadonlyArray<PersonaHubDelegation>) => Promise<PersonaHubResult>;
}) {
  const [drafts, setDrafts] = useState(() =>
    props.delegations.map((delegation, key) => ({ ...delegationDraft(delegation), key })),
  );
  const id = useId();
  const delegations = delegationsFrom(drafts);
  const change = (key: number, edit: Partial<DelegationDraft>) =>
    setDrafts(drafts.map((draft) => (draft.key === key ? { ...draft, ...edit } : draft)));
  const roleName = (role: string) => props.roles.find((entry) => entry.id === role)?.name ?? role;
  const { pending, problem, submit } = useSubmit(() =>
    delegations ? props.onSave(delegations) : Promise.resolve({ kind: "invalid" }),
  );
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>Delegated permissions</DialogTitle>
          <DialogDescription>
            The persona may grant these to a requester's agent, if the person on duty holds them
            too. Saving applies at once, also to grants already given.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            {drafts.map((draft, index) => (
              <div key={draft.key} className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-${draft.key}`}>Permission {index + 1}</Label>
                <Input
                  id={`${id}-${draft.key}`}
                  value={draft.permission}
                  maxLength={100}
                  placeholder="merge.approve"
                  onChange={(event) => change(draft.key, { permission: event.target.value })}
                />
                <span className="text-muted-foreground text-xs">
                  Only while all of these hold. The first three can hold only for a pull request.
                </span>
                {CHANGE_CONDITIONS.map(([kind, label]) => (
                  <label key={kind} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      aria-label={`Permission ${index + 1}: ${label}`}
                      checked={draft.changes.includes(kind)}
                      onCheckedChange={(checked) =>
                        change(draft.key, {
                          changes:
                            checked === true
                              ? [...draft.changes, kind]
                              : draft.changes.filter((other) => other !== kind),
                        })
                      }
                    />
                    {label}
                  </label>
                ))}
                {props.roles.length === 0 ? (
                  <Input
                    aria-label={`Permission ${index + 1} requester role`}
                    value={draft.roles[0] ?? ""}
                    placeholder="Requester role (optional)"
                    onChange={(event) => {
                      const role = event.target.value.trim();
                      change(draft.key, { roles: role ? [role] : [] });
                    }}
                  />
                ) : (
                  <Select
                    value={draft.roles[0] ?? ANY_ROLE}
                    onValueChange={(role) =>
                      change(draft.key, { roles: role && role !== ANY_ROLE ? [role] : [] })
                    }
                  >
                    <SelectTrigger aria-label={`Permission ${index + 1} requester role`}>
                      {draft.roles.map(roleName).join(" and ") || "Any requester role"}
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={ANY_ROLE}>Any requester role</SelectItem>
                      {props.roles.map((entry) => (
                        <SelectItem key={entry.id} value={entry.id}>
                          {entry.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                )}
                <Button
                  className="self-start"
                  size="sm"
                  variant="ghost"
                  onClick={() => setDrafts(drafts.filter((other) => other.key !== draft.key))}
                >
                  Remove permission {index + 1}
                </Button>
              </div>
            ))}
            <Button
              className="self-start"
              size="sm"
              variant="outline"
              disabled={drafts.length >= 50}
              onClick={() =>
                setDrafts([
                  ...drafts,
                  { key: nextKey(drafts), permission: "", changes: [], roles: [] },
                ])
              }
            >
              Add permission
            </Button>
            <Problem text={problem} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || delegations === null}>
            Save permissions
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

export function ReasonDialog(props: {
  readonly title: string;
  readonly confirm: string;
  readonly onClose: () => void;
  readonly onConfirm: (reason: string) => Promise<PersonaHubResult>;
}) {
  const [reason, setReason] = useState("");
  const id = useId();
  const { pending, problem, submit } = useSubmit(() => props.onConfirm(reason.trim()));
  return (
    <Frame onClose={props.onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>The reason is recorded with the decision.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-reason`}>Reason</Label>
              <Textarea
                id={`${id}-reason`}
                value={reason}
                maxLength={2000}
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
            <Problem text={problem} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || reason.trim() === ""}>
            {props.confirm}
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}
