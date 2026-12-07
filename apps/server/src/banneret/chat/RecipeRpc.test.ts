import { expect, it } from "@effect/vitest";
import {
  BANNERET_RECIPE_WS_METHODS,
  ThreadId,
  type BanneretRecipeSaveInput,
  type ChannelAction,
  type ChannelResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { BanneretEnrolment, type RelayEnrolment } from "../relay/Enrolment.ts";
import { builtInSecrets } from "../safety/secretScan.ts";
import { guardLaneChat, makeLaneAccess, type LaneAccess } from "./LaneBriefs.ts";
import { makeRecipeRunStore } from "./RecipeRuns.ts";
import { recipeRpcHandlers, type RecipeAccess } from "./RecipeRpc.ts";
import { makeRecipeSetups, recipeSetupRpcHandlers } from "./RecipeSetup.ts";
import { makeRecipes, recipeHandleId } from "./Recipes.ts";

const origin = "https://relay.example.test";
const calls: Array<{ method: string; path: string; body: any }> = [];
let refuse: ((path: string) => unknown) | undefined;
const relay = {
  origin,
  secretScanner: Effect.succeed(builtInSecrets),
  status: Effect.succeed({ machineId: "m_here" }),
  signedChat: (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    const error = refuse?.(method + " " + path);
    return error ? Effect.fail(error) : Effect.succeed({ status: 200, body: {} });
  },
} as unknown as RelayEnrolment;
const layer = Layer.mergeAll(
  SqlitePersistence.layerMemory,
  Layer.succeed(BanneretEnrolment, {
    ...BanneretEnrolment.defaultValue(),
    relay: (o: string) => Effect.succeed(o === origin ? relay : undefined),
  }),
);
const access = (overrides: Partial<RecipeAccess> = {}): RecipeAccess => ({
  offered: () => Effect.succeed(true),
  projectInWorkspace: (_origin, project) => Effect.succeed(project === "project-1"),
  ...overrides,
});
const input: BanneretRecipeSaveInput = {
  relayOrigin: origin,
  name: "export-bot",
  projectId: "project-1",
  instructions: "Summarize export failures.",
  maxConcurrent: 2,
  startWindowMinutes: 15,
  maxPerHour: 6,
  okBeforeRun: true,
  output: { posting: "now", checkPresets: ["changes_code"], checkText: "" },
};
const reset = () => {
  calls.length = 0;
  refuse = undefined;
};

it.effect("saves selected recipe context privately and refuses an unavailable model", () =>
  Effect.gen(function* () {
    reset();
    const handlers = yield* recipeRpcHandlers(
      Effect.succeed(true),
      access({
        modelAvailable: (pick) => Effect.succeed(pick.model === "gpt-test"),
        reportAvailable: () => Effect.succeed(true),
      }),
    );
    const model = { instanceId: "codex", model: "gpt-test" };
    const context = {
      memoryBoxes: ["chat", "project"],
      skills: ["export-check"],
      files: ["docs/run.md"],
      reportTo: { kind: "main" },
    } as const;
    expect(
      (yield* Effect.flip(
        handlers[BANNERET_RECIPE_WS_METHODS.save]({
          ...input,
          model: { ...model, model: "missing" },
        }),
      )).code,
    ).toBe("invalid");
    const saved = yield* handlers[BANNERET_RECIPE_WS_METHODS.save]({ ...input, model, context });
    expect(saved).toMatchObject({ model, context });
    expect(yield* handlers[BANNERET_RECIPE_WS_METHODS.list]({ relayOrigin: origin })).toEqual([
      saved,
    ]);
    expect(calls[0]?.body).toEqual({
      kind: "recipe",
      name: input.name,
      provider: "recipe",
      machineId: "m_here",
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("a recipe switch and undo compare the model and replay an applied receipt", () =>
  Effect.gen(function* () {
    reset();
    const handlers = yield* recipeRpcHandlers(Effect.succeed(true), access());
    const own = { instanceId: "codex", model: "gpt-test" };
    const fallback = { instanceId: "claude", model: "small" };
    const saved = yield* handlers[BANNERET_RECIPE_WS_METHODS.save]({ ...input, model: own });
    const store = yield* makeRecipes;
    const move = {
      origin,
      id: saved.id,
      projectId: input.projectId,
      key: "switch",
      before: own,
      after: fallback,
    };
    expect(yield* store.switchModel({ ...move, projectId: "elsewhere" })).toBe(false);
    expect(yield* store.switchModel(move)).toBe(true);
    expect(yield* store.switchModel(move)).toBe(true);
    expect((yield* store.get(origin, saved.id))?.model).toBe(fallback.model);
    expect(yield* store.switchModel({ ...move, key: "undo", before: fallback, after: own })).toBe(
      true,
    );
    expect((yield* store.get(origin, saved.id))?.model).toBe(own.model);
  }).pipe(Effect.provide(layer)),
);

it.effect("hands back the same unsaved recipe form only to a verified person", () =>
  Effect.gen(function* () {
    reset();
    const threadId = ThreadId.make("recipe-setup-00000000-0000-4000-8000-000000000001");
    const start = {
      threadId,
      relayOrigin: origin,
      conversationId: "c1",
      projectId: "project-1",
      form: {
        name: "Unfinished ",
        instructions: "",
        description: "",
        accounts: [
          { accountKey: "work", on: true, underPercent: 75 },
          { accountKey: "backup", on: true, underPercent: 65 },
        ],
        overrides: [{ requester: "person:p1", accounts: [], dailyCap: 12 }],
      },
    } as const;
    const setups = yield* makeRecipeSetups;
    const proposal = {
      name: input.name,
      instructions: input.instructions,
      description: "Summarize failures.",
      maxConcurrent: 1,
      maxPerHour: 6,
      startWindowMinutes: 15,
      okBeforeRun: true,
      output: { posting: "keep", checkPresets: [], checkText: "" },
    } as const;
    expect(yield* setups.propose(threadId, proposal)).toBe(false);
    const m = BANNERET_RECIPE_WS_METHODS;
    const agent = yield* recipeSetupRpcHandlers(Effect.succeed(false), access());
    const person = yield* recipeSetupRpcHandlers(Effect.succeed(true), access());
    expect((yield* agent[m.startSetup](start).pipe(Effect.flip)).code).toBe("not_person");
    expect(yield* person[m.readSetup]({ threadId })).toBeNull();

    yield* setups.add(start);
    yield* setups.add({ ...start, conversationId: "c2", form: { name: "A stale retry" } });
    expect(yield* person[m.readSetup]({ threadId })).toEqual({
      threadId,
      relayOrigin: origin,
      conversationId: "c1",
      projectId: "project-1",
      form: start.form,
      proposed: false,
    });
    expect(yield* setups.propose(threadId, proposal)).toBe(true);
    expect((yield* agent[m.readSetup]({ threadId }).pipe(Effect.flip)).code).toBe("not_person");
    const expected = {
      threadId,
      relayOrigin: origin,
      conversationId: "c1",
      projectId: "project-1",
      form: { ...start.form, ...proposal },
      proposed: true,
    };
    expect(yield* person[m.readSetup]({ threadId })).toEqual(expected);
    expect(yield* person[m.readSetup]({ threadId })).toEqual(expected);
    // An explicit empty list in the current proposal clears the seed's accounts.
    expect(yield* setups.propose(threadId, { ...proposal, accounts: [] })).toBe(true);
    expect((yield* person[m.readSetup]({ threadId }))?.form.accounts).toEqual([]);

    const moved = yield* recipeSetupRpcHandlers(
      Effect.succeed(true),
      access({ projectInWorkspace: () => Effect.succeed(false) }),
    );
    expect(yield* moved[m.readSetup]({ threadId })).toBeNull();
    expect(yield* (yield* makeRecipes).list(origin)).toEqual([]);
    expect(calls).toEqual([]);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        layer,
        Layer.mock(ThreadManagementService)({
          getThreadShell: () => Effect.succeed({ projectId: "project-1" } as never),
        }),
        Layer.mock(ProjectService)({}),
        Layer.mock(ProviderRegistry)({}),
        Layer.mock(ServerSettingsService)({}),
      ),
    ),
  ),
);

it.effect("only a person saves, lists, deletes or decides on recipes", () =>
  Effect.gen(function* () {
    reset();
    const asAgent = yield* recipeRpcHandlers(Effect.succeed(false), access());
    const m = BANNERET_RECIPE_WS_METHODS;
    const denied = [
      asAgent[m.list]({ relayOrigin: origin }),
      asAgent[m.save](input),
      asAgent[m.remove]({ relayOrigin: origin, id: "r_1" }),
      asAgent[m.runs]({ relayOrigin: origin }),
      asAgent[m.runs]({ relayOrigin: origin, pendingOnly: true }),
      asAgent[m.decide]({
        relayOrigin: origin,
        deliveryId: "d1",
        decision: "post",
        editedText: "changed",
      }),
      asAgent[m.decide]({ relayOrigin: origin, deliveryId: "d1", decision: "post" }),
      asAgent[m.decide]({ relayOrigin: origin, deliveryId: "d1", decision: "run" }),
      asAgent[m.decide]({ relayOrigin: origin, deliveryId: "d1", decision: "skip" }),
    ];
    for (const attempt of denied) expect((yield* Effect.flip(attempt)).code).toBe("not_person");
    expect(calls).toEqual([]);
    expect(yield* (yield* makeRecipes).list(origin)).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

it.effect("saves a recipe on this machine and tells the relay only its handle", () =>
  Effect.gen(function* () {
    reset();
    const person = yield* recipeRpcHandlers(Effect.succeed(true), access());
    const m = BANNERET_RECIPE_WS_METHODS;
    const saved = yield* person[m.save](input);
    expect(saved).toMatchObject({
      name: "export-bot",
      projectId: "project-1",
      maxConcurrent: 2,
      maxPerHour: 6,
      okBeforeRun: true,
    });
    expect(saved.handleId).toBe(recipeHandleId(saved.id));
    // What the relay hears: a recipe handle with a name and this machine. Nothing else.
    expect(calls).toEqual([
      {
        method: "PUT",
        path: "handles/" + saved.handleId,
        body: { kind: "recipe", name: "export-bot", provider: "recipe", machineId: "m_here" },
      },
    ]);
    expect(JSON.stringify(calls)).not.toContain("Summarize");
    expect(JSON.stringify(calls)).not.toContain("project-1");
    expect(yield* person[m.list]({ relayOrigin: origin })).toEqual([saved]);
    // Turning the OK off is a person's save like any other: it is stored as the person set it.
    const off = yield* person[m.save]({ ...input, id: saved.id, okBeforeRun: false });
    expect(off.okBeforeRun).toBe(false);
    yield* person[m.save]({ ...input, id: saved.id });
    // Editing keeps the handle and changes the saved recipe for later runs.
    const edited = yield* person[m.save]({ ...input, id: saved.id, instructions: "Be brief." });
    expect(edited.handleId).toBe(saved.handleId);
    expect((yield* person[m.list]({ relayOrigin: origin }))[0]?.instructions).toBe("Be brief.");
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "saves nothing when the relay offers no recipes, the project is elsewhere, or a secret is in it",
  () =>
    Effect.gen(function* () {
      reset();
      const m = BANNERET_RECIPE_WS_METHODS;
      const off = yield* recipeRpcHandlers(
        Effect.succeed(true),
        access({ offered: () => Effect.succeed(false) }),
      );
      expect((yield* Effect.flip(off[m.save](input))).code).toBe("recipes_unavailable");
      const person = yield* recipeRpcHandlers(Effect.succeed(true), access());
      expect((yield* Effect.flip(person[m.save]({ ...input, projectId: "elsewhere" }))).code).toBe(
        "invalid",
      );
      const secret = yield* Effect.flip(
        person[m.save]({ ...input, instructions: "use ghp_" + "a".repeat(36) }),
      );
      expect(secret.code).toBe("secret");
      expect((yield* Effect.flip(person[m.save]({ ...input, id: "r_missing" }))).code).toBe(
        "not_found",
      );
      // None of these reached the relay or the store.
      expect(calls).toEqual([]);
      expect(yield* (yield* makeRecipes).list(origin)).toEqual([]);
    }).pipe(Effect.provide(layer)),
);

it.effect("a name the relay refuses saves nothing here", () =>
  Effect.gen(function* () {
    reset();
    refuse = () => ({ code: "malformed", message: "That chat name is taken.", status: 400 });
    const person = yield* recipeRpcHandlers(Effect.succeed(true), access());
    expect((yield* Effect.flip(person[BANNERET_RECIPE_WS_METHODS.save](input))).code).toBe(
      "name_taken",
    );
    expect(yield* (yield* makeRecipes).list(origin)).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

it.effect("deleting a recipe retires its handle; its runs in progress stay", () =>
  Effect.gen(function* () {
    reset();
    const person = yield* recipeRpcHandlers(Effect.succeed(true), access());
    const m = BANNERET_RECIPE_WS_METHODS;
    const saved = yield* person[m.save](input);
    const store = yield* makeRecipeRunStore;
    yield* store.insert(
      {
        origin,
        delivery: "d1",
        handle: saved.handleId,
        recipe: saved.id,
        name: "export-bot",
        conversation: "c1",
        root: "root1",
        message: "m1",
        ask: null,
        state: "running",
        created: 1,
        expires: 2,
        window_ms: 900_000,
        invoker: null,
        invocation: null,
        project: "project-1",
        posting: "now",
      },
      1,
    );
    calls.length = 0;
    yield* person[m.remove]({ relayOrigin: origin, id: saved.id });
    expect(calls).toEqual([
      { method: "DELETE", path: "handles/" + saved.handleId, body: undefined },
    ]);
    expect(yield* person[m.list]({ relayOrigin: origin })).toEqual([]);
    expect(yield* person[m.runs]({ relayOrigin: origin, recipeId: saved.id })).toHaveLength(1);
    expect(yield* person[m.runs]({ relayOrigin: origin, pendingOnly: true })).toEqual([]);
    yield* store.move({ origin, delivery: "d1" }, ["running"], "kept", 2, {
      draft: "Original draft.",
    });
    const post = { relayOrigin: origin, deliveryId: "d1", decision: "post" } as const;
    expect((yield* Effect.flip(person[m.decide]({ ...post, editedText: " " }))).code).toBe(
      "invalid",
    );
    expect(
      (yield* Effect.flip(person[m.decide]({ ...post, editedText: "ghp_" + "a".repeat(36) }))).code,
    ).toBe("secret");
    expect(yield* person[m.runs]({ relayOrigin: origin, pendingOnly: true })).toMatchObject([
      { deliveryId: "d1", draft: "Original draft." },
    ]);
    const oldWorkspace = yield* recipeRpcHandlers(
      Effect.succeed(true),
      access({ projectInWorkspace: () => Effect.succeed(false) }),
    );
    expect(yield* oldWorkspace[m.runs]({ relayOrigin: origin, pendingOnly: true })).toEqual([]);
    expect(yield* oldWorkspace[m.runs]({ relayOrigin: origin, recipeId: saved.id })).toEqual([]);
    yield* person[m.decide]({ ...post, editedText: "Changed draft." });
    expect(calls.at(-1)).toMatchObject({ path: "messages", body: { text: "Changed draft." } });
    expect(yield* person[m.runs]({ relayOrigin: origin, pendingOnly: true })).toEqual([]);
    // Nothing waits to be decided.
    expect(
      (yield* Effect.flip(
        person[m.decide]({ relayOrigin: origin, deliveryId: "d1", decision: "post" }),
      )).code,
    ).toBe("not_found");
  }).pipe(Effect.provide(layer)),
);

it.effect("a recipe is subscribed by a person, as a local agent, and no one else's handle is", () =>
  Effect.gen(function* () {
    reset();
    const person = yield* recipeRpcHandlers(Effect.succeed(true), access());
    const saved = yield* person[BANNERET_RECIPE_WS_METHODS.save](input);
    // Built without the thread store here (the server has it): only saved recipes count as local.
    const lane = yield* makeLaneAccess as unknown as Effect.Effect<LaneAccess>;
    // Saved here for this relay: it counts as this machine's. Another relay's, or unknown, does not.
    expect(yield* lane.localAgent(origin, saved.handleId)).toBe(true);
    expect(yield* lane.localAgent("https://other.example.test", saved.handleId)).toBe(false);
    expect(yield* lane.localAgent(origin, "h_someone_elses")).toBe(false);
    const subscribed: string[] = [];
    const chat = (i: { relayOrigin: string; action: ChannelAction }) => {
      subscribed.push(i.action.kind);
      return Effect.succeed<ChannelResult>({ ok: true, value: null });
    };
    const subscribe = {
      relayOrigin: origin,
      action: {
        kind: "subscribeLane",
        id: "c1",
        agent: saved.handleId,
        lane: { agentLane: true, description: "Summarizes export failures." },
      },
    } satisfies { relayOrigin: string; action: ChannelAction };
    expect(yield* guardLaneChat(Effect.succeed(false), lane, chat)(subscribe)).toMatchObject({
      ok: false,
      code: "not_person",
    });
    yield* guardLaneChat(Effect.succeed(true), lane, chat)(subscribe);
    expect(subscribed).toEqual(["subscribeLane"]);
  }).pipe(Effect.provide(layer)),
);
