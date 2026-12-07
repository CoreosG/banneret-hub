// Banneret Hub: make or change a recipe and subscribe it to this channel's agent lane (PRD-ORCH-thread-header
// R60 to R62, R84, R85, R87). A recipe starts a new chat when it is invoked from the lane. What it knows
// stays on this machine: only its handle and the public description of this subscription go to the relay.
import {
  ChatSettings,
  type BudgetEntry,
  type BudgetOverride,
  RECIPE_CHECK_PRESETS,
  RECIPE_CHECK_TEXT_MAX,
  RECIPE_INSTRUCTIONS_MAX,
  RECIPE_DEFAULT_PER_HOUR,
  RECIPE_MAX_CONCURRENT,
  RECIPE_MAX_PER_HOUR,
  RECIPE_START_WINDOW_MINUTES,
  type BanneretRecipe,
  type RecipeContext,
  type RecipeSetupForm,
  ThreadId,
  memoryBoxes,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { EyeIcon, LockIcon, MessageSquareIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useId, useState, type FormEvent } from "react";

import { randomUUID } from "../../lib/utils";
import { useEnvironmentProviders } from "../../state/environments";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { relayKey, type RelayTarget } from "../enrolmentStore";
import { useOrchestrators } from "../orchestratorStore";
import { AccountList, OverrideList, type RequesterChoice } from "./AutoBudgetEditor";
import { autoBudgets, saveRecipeBudget } from "./autoBudgets";
import { chatErrorMessage, chatRpc, handles, useChatRead } from "./client";
import { DESCRIPTION_MAX } from "./lane";
import { useUsageGuard } from "../usageGuard/store";
import { useRecipeProjects } from "./recipeProjects";
import { deleteRecipe, saveRecipe, startRecipeSetup, useRecipeSavePermission } from "./recipes";

const decodeSettings = Schema.decodeUnknownSync(ChatSettings);
const PRESET_LABEL: Record<(typeof RECIPE_CHECK_PRESETS)[number], string> = {
  changes_code: "It changes code",
  touches_area: "It touches an area I did not name",
  cannot_finish: "It cannot finish",
  mentions_customer: "It mentions a customer",
};
const BOX_NAMES = {
  chat: "This chat",
  project: "Project",
  workspace: "Workspace",
  personal: "Personal",
} as const;
const EMPTY_CONTEXT: RecipeContext = { memoryBoxes: ["chat"], skills: [], files: [] };
const contextLines = (value: string) => [
  ...new Set(
    value
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  ),
];
const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function RecipeForm({
  target,
  workspaceId,
  conversationId,
  conversationName,
  recipes,
  current,
  setup,
  close,
  saved,
}: {
  target: RelayTarget;
  /** The workspace this channel belongs to: a recipe runs in one of its projects. */
  workspaceId: string;
  conversationId: string;
  conversationName: string;
  /** The person's recipes, to subscribe one that exists already. */
  recipes: readonly BanneretRecipe[];
  /** Set when changing a subscription: the recipe and the description kept here. */
  current?: { recipe: BanneretRecipe; description: string };
  setup?: { projectId: string; form: RecipeSetupForm; proposed: boolean };
  close: () => void;
  saved: () => void;
}) {
  const ids = useId();
  const navigate = useNavigate();
  const canSave = useRecipeSavePermission(target.environmentId);
  const projects = useRecipeProjects(target.environmentId, workspaceId);
  const [pick, setPick] = useState(current?.recipe.id ?? "");
  const start = current?.recipe ?? recipes.find((r) => r.id === pick);
  const seed = setup?.form;
  const context = seed?.context ?? start?.context;
  const output = seed?.output ?? start?.output;
  const [name, setName] = useState(seed?.name ?? start?.name ?? "");
  const [projectId, setProjectId] = useState(
    setup?.projectId ?? start?.projectId ?? projects[0]?.id ?? "",
  );
  const [model, setModel] = useState(seed?.model ?? start?.model);
  const [boxes, setBoxes] = useState(context?.memoryBoxes ?? EMPTY_CONTEXT.memoryBoxes);
  const [skills, setSkills] = useState(context?.skills.join("\n") ?? "");
  const [files, setFiles] = useState(context?.files.join("\n") ?? "");
  const [reportTo, setReportTo] = useState(context?.reportTo);
  const [approvalTo, setApprovalTo] = useState(context?.approvalTo);
  const designations = useOrchestrators((state) => state.byRelay[relayKey(target)]);
  const reportProjects = projects.filter((project) => designations?.projects[project.id]);
  const providers = (useEnvironmentProviders().get(target.environmentId) ?? []).filter(
    (provider) => provider.enabled && provider.installed,
  );
  const modelKey = (pick: NonNullable<BanneretRecipe["model"]>) =>
    JSON.stringify([pick.instanceId, pick.model]);
  const modelOptions = providers.map((provider) => ({
    provider,
    models: provider.models.map((entry) => ({
      name: entry.name,
      pick: { instanceId: provider.instanceId, model: entry.slug },
    })),
  }));
  const modelAvailable =
    model === undefined ||
    modelOptions.some(({ models }) =>
      models.some(({ pick }) => modelKey(pick) === modelKey(model)),
    );
  const [instructions, setInstructions] = useState(seed?.instructions ?? start?.instructions ?? "");
  const [maxConcurrent, setMaxConcurrent] = useState(
    seed?.maxConcurrent ?? start?.maxConcurrent ?? 1,
  );
  const [windowMinutes, setWindowMinutes] = useState(
    seed?.startWindowMinutes ?? start?.startWindowMinutes ?? RECIPE_START_WINDOW_MINUTES,
  );
  const [perHour, setPerHour] = useState(
    seed?.maxPerHour ?? start?.maxPerHour ?? RECIPE_DEFAULT_PER_HOUR,
  );
  // On unless a person turned it off for this recipe.
  const [okBeforeRun, setOkBeforeRun] = useState(seed?.okBeforeRun ?? start?.okBeforeRun ?? true);
  // Part K: the accounts a run may use when a rule accepts a question for it, and overrides for requesters.
  const usage = useUsageGuard(target.environmentId);
  const budget = useChatRead(() => autoBudgets(target), "form");
  const rules = useChatRead(async () => {
    const [settings, agents] = await Promise.all([
      chatRpc.run(target, { kind: "dmSettings" }),
      handles(target),
    ]);
    const names = new Map(agents.map((h) => [h.id, h.login]));
    return decodeSettings(settings).agentAsks.auto.flatMap((rule): RequesterChoice[] =>
      "person" in rule.from
        ? [{ requester: "person:" + rule.from.person.id, label: rule.from.person.login }]
        : "agent" in rule.from
          ? [
              {
                requester: "agent:" + rule.from.agent,
                label: names.get(rule.from.agent) ?? rule.from.agent,
              },
            ]
          : [{ requester: "role:" + rule.from.role.id, label: rule.from.role.name }],
    );
  }, "form");
  const saved0 = start ? budget.value?.recipes.find((r) => r.recipeId === start.id) : undefined;
  const [entries, setEntries] = useState<readonly BudgetEntry[] | undefined>(seed?.accounts);
  const [overrides, setOverrides] = useState<readonly BudgetOverride[] | undefined>(
    seed?.overrides,
  );
  const accountEntries = entries ?? saved0?.accounts ?? [];
  const overrideList = overrides ?? saved0?.overrides ?? [];
  const [posting, setPosting] = useState<BanneretRecipe["output"]["posting"]>(
    output?.posting ?? "keep",
  );
  const [presets, setPresets] = useState<BanneretRecipe["output"]["checkPresets"]>(
    output?.checkPresets ?? [],
  );
  const [checkText, setCheckText] = useState(output?.checkText ?? "");
  const [description, setDescription] = useState(seed?.description ?? current?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedRecipeId, setSavedRecipeId] = useState<string>();
  // Choosing another existing recipe loads its fields into the form.
  const choose = (id: string) => {
    setPick(id);
    setSavedRecipeId(undefined);
    const next = recipes.find((r) => r.id === id);
    setName(next?.name ?? "");
    setProjectId(next?.projectId ?? projects[0]?.id ?? "");
    setModel(next?.model);
    setBoxes(next?.context?.memoryBoxes ?? EMPTY_CONTEXT.memoryBoxes);
    setSkills(next?.context?.skills.join("\n") ?? "");
    setFiles(next?.context?.files.join("\n") ?? "");
    setReportTo(next?.context?.reportTo);
    setApprovalTo(next?.context?.approvalTo);
    setInstructions(next?.instructions ?? "");
    setMaxConcurrent(next?.maxConcurrent ?? 1);
    setWindowMinutes(next?.startWindowMinutes ?? RECIPE_START_WINDOW_MINUTES);
    setEntries(undefined);
    setOverrides(undefined);
    setPerHour(next?.maxPerHour ?? RECIPE_DEFAULT_PER_HOUR);
    setOkBeforeRun(next?.okBeforeRun ?? true);
    setPosting(next?.output.posting ?? "keep");
    setPresets(next?.output.checkPresets ?? []);
    setCheckText(next?.output.checkText ?? "");
  };
  const text = description.trim();
  const ready =
    canSave &&
    (posting !== "orchestrator" || approvalTo !== undefined) &&
    NAME.test(name) &&
    projectId !== "" &&
    instructions.trim().length > 0 &&
    text.length > 0 &&
    text.length <= DESCRIPTION_MAX;
  const fields = {
    context: {
      memoryBoxes: boxes,
      skills: contextLines(skills),
      files: contextLines(files),
      ...(reportTo && { reportTo }),
      ...(posting === "orchestrator" && approvalTo && { approvalTo }),
    },
    instructions,
    maxConcurrent,
    startWindowMinutes: windowMinutes,
    maxPerHour: perHour,
    okBeforeRun,
    output: {
      posting,
      checkPresets: presets,
      checkText: checkText.trim(),
    },
  };
  const canGuide =
    !current &&
    !start &&
    !setup &&
    !savedRecipeId &&
    canSave &&
    projects.some((project) => project.id === projectId);
  const [setupThreadId] = useState(() => ThreadId.make("recipe-setup-" + randomUUID()));
  async function guide() {
    if (!canGuide || busy || text.length > DESCRIPTION_MAX) return;
    setBusy(true);
    setError("");
    try {
      await startRecipeSetup(target, {
        threadId: setupThreadId,
        conversationId,
        projectId,
        form: {
          ...fields,
          ...(model && { model }),
          name,
          description: text,
          accounts: accountEntries,
          overrides: overrideList,
        },
      });
      await navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: target.environmentId, threadId: setupThreadId },
      });
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open the setup chat.");
      setBusy(false);
    }
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    const existingId = savedRecipeId ?? start?.id;
    let recipe: BanneretRecipe;
    try {
      recipe = await saveRecipe(target, {
        ...(existingId && { id: existingId }),
        name,
        projectId,
        ...(model && { model }),
        ...fields,
        instructions: instructions.trim(),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the recipe.");
      setBusy(false);
      return;
    }
    setSavedRecipeId(recipe.id);
    try {
      await chatRpc.run(target, {
        kind: "subscribeLane",
        id: conversationId,
        agent: recipe.handleId,
        lane: { agentLane: true, description: text },
      });
    } catch (cause) {
      setError("The recipe was saved, but it was not subscribed here: " + chatErrorMessage(cause));
      setBusy(false);
      saved();
      return;
    }
    // The budgets are this machine's too; a recipe saved without them still runs on its own account.
    try {
      await saveRecipeBudget(target, {
        recipeId: recipe.id,
        accounts: accountEntries,
        overrides: overrideList,
      });
    } catch (cause) {
      setError(
        "The recipe was saved and subscribed, but its budgets were not: " +
          (cause instanceof Error ? cause.message : "try again."),
      );
      setBusy(false);
      saved();
      return;
    }
    saved();
    close();
  }
  async function remove() {
    if (!current || !canSave || busy) return;
    setBusy(true);
    try {
      await deleteRecipe(target, current.recipe.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete the recipe.");
      setBusy(false);
      return;
    }
    saved();
    close();
  }
  const field = "rounded-md border bg-background px-2 text-sm";
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogPopup>
        <form onSubmit={(e) => void submit(e)} className="contents">
          <DialogHeader>
            <DialogTitle>{current ? "Change recipe" : "Add a recipe"}</DialogTitle>
            <DialogDescription>
              #{conversationName}. A recipe starts a new chat when someone mentions it or asks it
              something in the agents lane. Changes apply to future runs only.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel data-lane-recipe>
            <div className="grid gap-4">
              {!current && !setup && !start && !savedRecipeId && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                  <p className="max-w-xs text-sm text-muted-foreground">
                    Start a private chat to fill in this form with an agent.
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy || !canGuide || text.length > DESCRIPTION_MAX}
                    onClick={() => void guide()}
                  >
                    <MessageSquareIcon />
                    Guide me in chat
                  </Button>
                </div>
              )}
              {setup?.proposed && (
                <p className="text-sm text-muted-foreground">
                  Review the proposed fields before saving.
                </p>
              )}
              {!current && !setup && recipes.length > 0 && (
                <label className="grid gap-1 text-sm" htmlFor={ids + "-pick"}>
                  <span className="font-medium">Recipe</span>
                  <select
                    id={ids + "-pick"}
                    aria-label="Recipe"
                    value={pick}
                    disabled={busy}
                    onChange={(e) => choose(e.target.value)}
                    className={"h-8 " + field}
                  >
                    <option value="">A new recipe</option>
                    {recipes.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="grid gap-1 text-sm">
                <span className="font-medium">Name</span>
                <input
                  aria-label="Recipe name"
                  value={name}
                  disabled={busy}
                  maxLength={32}
                  onChange={(e) => setName(e.target.value.toLowerCase())}
                  className={"h-8 " + field}
                />
                <span className="text-xs text-muted-foreground">
                  Lowercase letters, numbers and hyphens. Others mention it as you/{name || "name"}.
                </span>
              </label>
              <label className="grid gap-1 text-sm">
                <span className="font-medium">Project</span>
                <select
                  aria-label="Project"
                  value={projectId}
                  disabled={busy}
                  onChange={(e) => setProjectId(e.target.value)}
                  className={"h-8 " + field}
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
                <span className="text-xs text-muted-foreground">
                  Runs use your account on this machine.
                </span>
              </label>
              <label className="grid gap-1 text-sm">
                <span className="font-medium">Model</span>
                <select
                  value={model ? modelKey(model) : ""}
                  disabled={busy}
                  className={"h-8 " + field}
                  onChange={(event) => {
                    const value = event.target.value;
                    setModel(
                      modelOptions
                        .flatMap(({ models }) => models)
                        .find(({ pick }) => modelKey(pick) === value)?.pick,
                    );
                  }}
                >
                  <option value="">Project default</option>
                  {model && !modelAvailable && (
                    <option value={modelKey(model)} disabled>
                      {model.model} (unavailable)
                    </option>
                  )}
                  {modelOptions.map(({ provider, models }) => (
                    <optgroup
                      key={provider.instanceId}
                      label={provider.displayName ?? provider.driver}
                    >
                      {models.map(({ name, pick }) => (
                        <option key={modelKey(pick)} value={modelKey(pick)}>
                          {name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <section className="grid gap-1 rounded-lg border border-dashed p-3">
                <h3 className="flex items-center gap-1.5 text-sm font-medium">
                  <LockIcon aria-hidden className="size-3.5" />
                  Instructions
                  <span className="rounded bg-accent px-1.5 py-0.5 text-2xs font-semibold">
                    Only its runs see them
                  </span>
                </h3>
                <textarea
                  aria-label="Instructions"
                  value={instructions}
                  disabled={busy}
                  rows={5}
                  maxLength={RECIPE_INSTRUCTIONS_MAX}
                  onChange={(e) => setInstructions(e.target.value)}
                  className="rounded-md border bg-background p-2 text-sm"
                />
                <span className="justify-self-end text-xs tabular-nums text-muted-foreground">
                  {instructions.length} of {RECIPE_INSTRUCTIONS_MAX} characters
                </span>
              </section>
              <fieldset disabled={busy} className="grid gap-1 text-sm">
                <legend className="font-medium">Memory boxes</legend>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  {memoryBoxes.map((box) => (
                    <label className="flex items-center gap-1.5" key={box}>
                      <input
                        type="checkbox"
                        checked={boxes.includes(box)}
                        onChange={(event) =>
                          setBoxes(
                            event.target.checked
                              ? [...boxes, box]
                              : boxes.filter((chosen) => chosen !== box),
                          )
                        }
                      />
                      {BOX_NAMES[box]}
                    </label>
                  ))}
                </div>
                <p className="text-muted-foreground text-xs">
                  Runs use the boxes this workspace allows.
                </p>
              </fieldset>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1 text-sm">
                  <span className="font-medium">Skills</span>
                  <textarea
                    rows={2}
                    className={"py-1 " + field}
                    value={skills}
                    disabled={busy}
                    onChange={(event) => setSkills(event.target.value)}
                  />
                  <span className="text-muted-foreground text-xs">One skill name per line.</span>
                </label>
                <label className="grid gap-1 text-sm">
                  <span className="font-medium">Files</span>
                  <textarea
                    rows={2}
                    className={"py-1 " + field}
                    value={files}
                    disabled={busy}
                    onChange={(event) => setFiles(event.target.value)}
                  />
                  <span className="text-muted-foreground text-xs">
                    One project-relative path per line.
                  </span>
                </label>
              </div>
              <p className="text-muted-foreground text-xs">
                Anyone who can wake this recipe can ask it to repeat what it reads from memory,
                skills, or files, and “Post right away” posts its reply.
              </p>
              <label className="grid gap-1 text-sm">
                <span className="font-medium">Report to</span>
                <select
                  className={"h-8 " + field}
                  disabled={busy}
                  value={
                    reportTo?.kind === "project"
                      ? `project:${reportTo.projectId}`
                      : (reportTo?.kind ?? "")
                  }
                  onChange={(event) => {
                    const choice = event.target.value;
                    setReportTo(
                      choice === "main"
                        ? { kind: "main" }
                        : choice.startsWith("project:")
                          ? { kind: "project", projectId: choice.slice(8) }
                          : undefined,
                    );
                  }}
                >
                  <option value="">None</option>
                  {(designations?.main || reportTo?.kind === "main") && (
                    <option value="main">Main orchestrator</option>
                  )}
                  {reportProjects.map((project) => (
                    <option key={project.id} value={`project:${project.id}`}>
                      {project.title}
                    </option>
                  ))}
                  {reportTo?.kind === "project" &&
                    !reportProjects.some((project) => project.id === reportTo.projectId) && (
                      <option value={`project:${reportTo.projectId}`} disabled>
                        Project orchestrator unavailable
                      </option>
                    )}
                </select>
              </label>

              <section className="grid gap-1 rounded-lg border p-3">
                <h3 className="flex items-center gap-1.5 text-sm font-medium">
                  <EyeIcon aria-hidden className="size-3.5" />
                  Public description
                  <span className="rounded bg-accent px-1.5 py-0.5 text-2xs font-semibold">
                    Others see this
                  </span>
                </h3>
                <textarea
                  aria-label="Public description"
                  value={description}
                  disabled={busy}
                  rows={2}
                  maxLength={DESCRIPTION_MAX + 40}
                  onChange={(e) => setDescription(e.target.value)}
                  className="rounded-md border bg-background p-2 text-sm"
                />
                <span
                  className="justify-self-end text-xs tabular-nums text-muted-foreground"
                  data-over={text.length > DESCRIPTION_MAX}
                >
                  {text.length} of {DESCRIPTION_MAX} characters
                </span>
              </section>
              <fieldset className="grid gap-2 text-sm" disabled={busy}>
                <legend className="font-medium">Limits</legend>
                <label className="flex items-center gap-2">
                  Most runs at once
                  <select
                    aria-label="Most runs at once"
                    value={maxConcurrent}
                    onChange={(e) => setMaxConcurrent(Number(e.target.value))}
                    className={"h-8 " + field}
                  >
                    {Array.from({ length: RECIPE_MAX_CONCURRENT }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-2">
                  Start within
                  <input
                    type="number"
                    aria-label="Start window in minutes"
                    min={1}
                    max={60}
                    value={windowMinutes}
                    onChange={(e) =>
                      setWindowMinutes(Math.max(1, Math.min(60, Number(e.target.value) || 1)))
                    }
                    className={"h-8 w-20 " + field}
                  />
                  minutes, else it is refused
                </label>
                <label className="flex items-center gap-2">
                  Most runs in an hour
                  <input
                    type="number"
                    aria-label="Most runs in an hour"
                    min={1}
                    max={RECIPE_MAX_PER_HOUR}
                    value={perHour}
                    onChange={(e) =>
                      setPerHour(
                        Math.max(1, Math.min(RECIPE_MAX_PER_HOUR, Number(e.target.value) || 1)),
                      )
                    }
                    className={"h-8 w-20 " + field}
                  />
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label="OK before each run"
                    checked={okBeforeRun}
                    onChange={(e) => setOkBeforeRun(e.target.checked)}
                  />
                  OK before each run
                  <span className="text-xs text-muted-foreground">
                    (each waits for you in Needs you)
                  </span>
                </label>
              </fieldset>
              <fieldset className="grid gap-2 text-sm" disabled={busy}>
                <legend className="font-medium">Output</legend>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name={ids + "-posting"}
                    aria-label="Post right away"
                    checked={posting === "now"}
                    onChange={() => setPosting("now")}
                  />
                  Post right away
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name={ids + "-posting"}
                    aria-label="Hold for me"
                    checked={posting === "keep"}
                    onChange={() => setPosting("keep")}
                  />
                  Hold for me
                  <span className="text-xs text-muted-foreground">(nothing posts by itself)</span>
                </label>
                {(designations?.main ||
                  reportProjects.length > 0 ||
                  posting === "orchestrator") && (
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name={ids + "-posting"}
                      checked={posting === "orchestrator"}
                      onChange={() => setPosting("orchestrator")}
                    />
                    Keep for the orchestrator's approval
                  </label>
                )}
                {posting === "orchestrator" && (
                  <label className="grid gap-1">
                    Approving orchestrator
                    <select
                      className={"h-8 " + field}
                      value={
                        approvalTo?.kind === "project"
                          ? `project:${approvalTo.projectId}`
                          : (approvalTo?.kind ?? "")
                      }
                      onChange={(event) => {
                        const value = event.target.value;
                        setApprovalTo(
                          value === "main"
                            ? { kind: "main" }
                            : value.startsWith("project:")
                              ? { kind: "project", projectId: value.slice(8) }
                              : undefined,
                        );
                      }}
                    >
                      <option value="">Choose an orchestrator</option>
                      {(designations?.main || approvalTo?.kind === "main") && (
                        <option value="main">Main orchestrator</option>
                      )}
                      {reportProjects.map((project) => (
                        <option key={project.id} value={`project:${project.id}`}>
                          {project.title}
                        </option>
                      ))}
                      {approvalTo?.kind === "project" &&
                        !reportProjects.some((project) => project.id === approvalTo.projectId) && (
                          <option value={`project:${approvalTo.projectId}`} disabled>
                            Project orchestrator unavailable
                          </option>
                        )}
                    </select>
                  </label>
                )}
                <p className="pt-1 font-medium">Check with me first if…</p>
                {RECIPE_CHECK_PRESETS.map((preset) => (
                  <label key={preset} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={PRESET_LABEL[preset]}
                      checked={presets.includes(preset)}
                      onChange={(e) =>
                        setPresets(
                          e.target.checked
                            ? [...presets, preset]
                            : presets.filter((p) => p !== preset),
                        )
                      }
                    />
                    {PRESET_LABEL[preset]}
                  </label>
                ))}
                <textarea
                  aria-label="Other conditions"
                  value={checkText}
                  rows={2}
                  maxLength={RECIPE_CHECK_TEXT_MAX}
                  placeholder="Anything else the run should check"
                  onChange={(e) => setCheckText(e.target.value)}
                  className="rounded-md border bg-background p-2 text-sm"
                />
                <span className="text-xs text-muted-foreground">
                  The run judges these and may always keep its result back. A kept result waits for
                  you in the recipe's row; it never posts by itself.
                </span>
              </fieldset>
              <fieldset className="grid gap-2 text-sm" disabled={busy} data-recipe-budget>
                <legend className="font-medium">Accounts for questions a rule accepts</legend>
                <p className="text-xs text-muted-foreground">
                  When one of your auto-accept rules accepts a question for this recipe, the run
                  uses the first account here that is on, whose usage can be read, that the guard
                  has not stopped and that is under its limit. With none left the question waits for
                  your click. This stays on this machine.
                </p>
                <AccountList
                  label="Accounts"
                  accounts={usage?.accounts ?? []}
                  entries={accountEntries}
                  disabled={busy}
                  change={setEntries}
                />
                <p className="pt-1 font-medium">Overrides for a requester</p>
                <OverrideList
                  accounts={usage?.accounts ?? []}
                  requesters={rules.value ?? []}
                  overrides={overrideList}
                  disabled={busy}
                  change={setOverrides}
                />
              </fieldset>
              {error && <p role="alert">{error}</p>}
            </div>
          </DialogPanel>
          <DialogFooter>
            {current && (
              <Button
                type="button"
                variant="destructive-outline"
                disabled={busy || !canSave}
                onClick={() => void remove()}
              >
                Delete recipe
              </Button>
            )}
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready || busy}>
              {current ? "Save" : "Save and subscribe"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
