// oxlint-disable effecttsgo/node-builtin-import -- read bounded SKILL.md files from the calling checkout.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { memoryBoxes, type ThreadId, type EnvironmentId } from "@t3tools/contracts";
import { applyThreadToolOverrides, isSkillDisabled } from "@t3tools/shared/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { BanneretRelayFeed, sectionFlags } from "../relay/RelayFeed.ts";
import { memoryAccess, offeredToSkills, unavailable, type SkillNeed } from "../memory/access.ts";
import { agentMemoryBoxes, notesFor } from "../memory/agentAccess.ts";
import type { NoteScope } from "../memory/store.ts";
import { verifyBundle } from "./served.ts";
import { defaultText } from "./defaults.ts";
import { parseSkill, skillName } from "./format.ts";

export const defaults = defaultText.map((text) => ({
  ...parseSkill(text),
  layer: "default",
  trust: "shipped",
}));
/** What a default's procedure cannot work without. A default not named here needs nothing. */
const defaultNeeds: Readonly<Record<string, SkillNeed>> = {
  "answer-a-question": "asks",
  "review-a-change": "reviews",
  "move-a-task": "tasks",
  "release-a-task": "tasks",
  "save-memory": "memory",
  "start-a-task": "tasks",
  "take-a-task": "tasks",
  "write-a-hand-off": "tasks",
};
export const defaultsFor = (offered: ReadonlySet<SkillNeed>) =>
  defaults.filter((skill) => {
    const need = defaultNeeds[skill.name];
    return need === undefined || offered.has(need);
  });
type Skill = ReturnType<typeof parseSkill> & {
  layer: string;
  trust: string;
  locked?: boolean;
  key?: string;
};

export function mergeSkills(...layers: ReadonlyArray<Skill>[]) {
  const effective = new Map<string, Skill>();
  for (const layer of layers)
    for (const skill of layer) {
      if (!effective.get(skill.name)?.locked) effective.set(skill.name, skill);
    }
  return effective;
}

export async function projectSkills(root: string) {
  const dir = NodePath.join(await NodeFSP.realpath(root).catch(() => root), "skills");
  const entries = await NodeFSP.readdir(dir, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  if (!entries.length || (await NodeFSP.realpath(dir)) !== dir) return [];
  const skills: Skill[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !skillName.test(entry.name)) continue;
    const file = NodePath.join(dir, entry.name, "SKILL.md");
    const stat = await NodeFSP.lstat(file).catch(() => undefined);
    if (!stat?.isFile() || stat.size > 65536) continue;
    const skill = parseSkill(await NodeFSP.readFile(file, "utf8"));
    if (skill.name === entry.name) skills.push({ ...skill, layer: "project", trust: "trusted" });
  }
  return skills;
}

const guideChoice = Schema.optional(Schema.NullOr(Schema.String));
const companyCatalog = Schema.Struct({
  bundleSha: Schema.optional(Schema.String),
  answerGuidance: Schema.optional(Schema.Struct({ question: guideChoice, review: guideChoice })),
  disabledDefaults: Schema.optional(Schema.Array(Schema.String.check(Schema.isPattern(skillName)))),
  skills: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.String,
      text: Schema.String,
      locked: Schema.Boolean,
    }),
  ),
});
const advertised = Schema.is(
  Schema.Struct({ skills: Schema.Struct({ registry: Schema.Literal(true) }) }),
);
/** The skills this thread switches off: upstream's settings, project and thread switches. */
const disabledSkills = Effect.fn("BanneretSkills.disabled")(function* (thread: ThreadId) {
  const shell = yield* (yield* ThreadManagementService).getThreadShell(thread);
  if (!shell) return [];
  const settings = yield* (yield* ServerSettingsService).getSettings;
  return applyThreadToolOverrides(
    resolveProjectSettings(settings, shell.projectId).settings,
    shell.toolOverrides,
  ).disabledSkills;
});

/**
 * The skills a thread's agent sees. A skill the thread's tool switches turn off is left out, as the
 * provider leaves out its own. Stored skill notes follow the thread's boxes like any note
 * (docs/hub/map/memory.md#memory-boxes): none without a note box. `person` is the person's
 * own screen, which sees the whole store.
 */
export const skillCatalog = Effect.fn("BanneretSkills.catalog")(
  function* (thread: ThreadId, environment: EnvironmentId, options?: { readonly person: true }) {
    const access = yield* memoryAccess(thread, environment, "skills");
    const boxes = options?.person
      ? memoryBoxes
      : (yield* agentMemoryBoxes(thread, environment)).boxes;
    const notes: NoteScope | undefined = options?.person ? undefined : notesFor(boxes);
    const readsWorkspace = options?.person || notes !== undefined;
    const readsPersonal = boxes.includes("personal");
    // Skills owned elsewhere leave only the person's own and the checkout's.
    const registry = !(
      access.origin && (yield* (yield* BanneretRelayFeed).elsewhere(access.origin))?.skills
    );
    let chatFlags: readonly string[] = [];
    let company: Skill[] = [];
    let verified = false;
    const disabledDefaults = new Set<string>();
    if (access.origin && registry) {
      const relay = yield* (yield* BanneretEnrolment).relay(access.origin);
      if (!relay) return yield* unavailable();
      const caps = yield* relay.signedGet("/relay/v1/capabilities");
      if (caps.status !== 200) return yield* unavailable();
      chatFlags = sectionFlags(caps.body, "chat") ?? [];
      if (advertised(caps.body)) {
        const reply = yield* relay.signedGet("/relay/v1/skills");
        if (reply.status !== 200) return yield* unavailable();
        const data = yield* Schema.decodeUnknownEffect(companyCatalog)(reply.body);
        if (data.bundleSha !== undefined) {
          yield* Effect.try({ try: () => verifyBundle(data), catch: unavailable });
          verified = true;
        }
        for (const name of data.disabledDefaults ?? []) disabledDefaults.add(name);
        if (data.answerGuidance?.question !== undefined) disabledDefaults.add("answer-a-question");
        if (data.answerGuidance?.review !== undefined) disabledDefaults.add("review-a-change");
        company = yield* Effect.try({
          try: () =>
            data.skills.map((entry) => {
              // Versioned bundles already checked every document against its metadata.
              if (!verified) {
                const skill = parseSkill(entry.text);
                if (entry.name !== skill.name || entry.description !== skill.description)
                  throw new Error("Invalid company skill.");
              }
              return { ...entry, layer: "company", trust: "trusted" };
            }),
          catch: unavailable,
        });
      }
    }
    const project = yield* Effect.tryPromise({
      try: () => projectSkills(access.root),
      catch: unavailable,
    });
    const listNotes = (s: Parameters<Parameters<typeof access.open>[0]>[0]) =>
      s
        .list(false)
        .filter(
          (row) =>
            row.kind === "skill" && !["proposed", "disputed", "archived"].includes(row.trust),
        )
        .map((row) => ({
          ...parseSkill(row.text),
          layer: row.scope,
          trust: row.trust,
          key: row.key,
        }));
    const stored = readsWorkspace ? yield* access.open(listNotes, undefined, notes) : [];
    const own = readsPersonal
      ? yield* access.openPersonal(listNotes, undefined, !options?.person)
      : [];
    // Later layers win: personal, workspace, the checkout's skills, then the project's notes.
    const skills = mergeSkills(
      registry
        ? defaultsFor(yield* offeredToSkills(thread, environment, chatFlags)).filter(
            (skill) => !disabledDefaults.has(skill.name),
          )
        : [],
      company,
      own,
      stored.filter((s) => s.layer === "workspace"),
      project,
      stored.filter((s) => s.layer === "project"),
    );
    if (!options?.person) {
      const disabled = yield* disabledSkills(thread);
      for (const name of skills.keys()) if (isSkillDisabled(disabled, name)) skills.delete(name);
    }
    /** Opens the workspace store under the same scope the catalog was read with. */
    const open = <T>(run: Parameters<typeof access.open<T>>[0]) =>
      readsWorkspace ? access.open(run, undefined, notes) : Effect.fail(unavailable());
    const openPersonal = <T>(run: Parameters<typeof access.openPersonal<T>>[0]) =>
      readsPersonal
        ? access.openPersonal(run, undefined, !options?.person)
        : Effect.fail(unavailable());
    const guide = skills.get("company-instructions");
    const companyInstructions = verified && guide?.layer === "company" && guide.locked === true;
    return { access, skills, open, openPersonal, companyInstructions };
  },
  Effect.mapError(() => unavailable()),
);

export const describeSkill = (skill: Skill) => ({
  name: skill.name,
  description: skill.description,
  layer: skill.layer,
  trust: skill.trust,
  locked: skill.locked ?? false,
});
