import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadSearch from "../../orchestration-v2/ThreadSearch.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { UnconfirmedCaller } from "../deviceGate.ts";
import { WorkspacePolicySource } from "../workspacePolicy.ts";
import { withSetupOwner } from "./recipeSetupPrivacy.ts";
import * as RecipeSetupSearch from "./recipeSetupSearch.ts";

const layerTest = Layer.mergeAll(
  RecipeSetupSearch.layer.pipe(Layer.provide(ThreadSearch.layer)),
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
  ProjectStore.layer,
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const providerInstanceId = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("project:persona-search");
const at = DateTime.makeUnsafe(Date.UTC(2026, 8, 27));
const plain = ThreadId.make("thread:plain");
const persona = ThreadId.make("persona-chat-00000000-0000-4000-8000-000000000001");
const delegated = ThreadId.make("thread:delegated");
const setup = ThreadId.make("recipe-setup-00000000-0000-4000-8000-000000000001");

/** A settled thread, so every kind of search can reach it. */
const thread = (id: ThreadId, root = id): OrchestrationV2DomainEvent => ({
  id: EventId.make(`created:${id}`),
  type: "thread.created",
  threadId: id,
  providerInstanceId,
  occurredAt: at,
  payload: {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId,
    title: `needle ${id}`,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    linkedPullRequest: null,
    branchPullRequest: null,
    activeProviderThreadId: null,
    lineage:
      root === id
        ? { parentThreadId: null, relationshipToParent: null, rootThreadId: id }
        : { parentThreadId: root, relationshipToParent: "subagent", rootThreadId: root },
    forkedFrom: null,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: "settled",
    settledAt: at,
    lastVisitedAt: null,
    deletedAt: null,
  },
});

const message = (threadId: ThreadId): OrchestrationV2DomainEvent => ({
  id: EventId.make(`message:${threadId}`),
  type: "message.updated",
  threadId,
  providerInstanceId,
  occurredAt: at,
  payload: {
    createdBy: "user",
    creationSource: "web",
    id: MessageId.make(`message:${threadId}`),
    threadId,
    runId: null,
    nodeId: null,
    role: "user",
    text: "a haystack question",
    attachments: [],
    streaming: false,
    createdAt: at,
    updatedAt: at,
  },
});

/** Every thread the three searches return to this caller. */
const found = (person: boolean) =>
  Effect.gen(function* () {
    const search = yield* ThreadSearch.ThreadSearch;
    const ids = (matches: ReadonlyArray<{ readonly threadId: ThreadId }>) =>
      matches.map((match) => match.threadId).toSorted();
    return {
      messages: ids((yield* search.search({ query: "haystack" })).matches),
      titles: ids((yield* search.searchThreads({ query: "needle" })).matches),
      older: (yield* search.searchOlderSettled({
        query: "needle",
        before: "2030-01-01T00:00:00.000Z",
        messageThreadIds: [persona, delegated, setup, plain],
      })).toSorted(),
    };
  }).pipe(withSetupOwner(Effect.succeed(person)));

it.layer(layerTest)("search and private chats", (it) => {
  it.effect("finds a persona chat for its person only, and a setup chat for nobody", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectStore.ProjectStoreV2;
      const created = DateTime.formatIso(at);
      yield* projects.apply({
        sequence: 0,
        eventId: EventId.make("created:project"),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: created,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "Persona search",
          workspaceRoot: "/work/persona-search",
          defaultModelSelection: null,
          scripts: [],
          createdAt: created,
          updatedAt: created,
        },
      });
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      yield* Effect.forEach(
        [
          thread(plain),
          thread(persona),
          thread(delegated, persona),
          thread(setup),
          ...[plain, persona, delegated, setup].map(message),
        ],
        projections.apply,
        { discard: true },
      );

      const own = [persona, plain];
      expect(yield* found(true)).toMatchObject({ messages: own, titles: own });
      expect(yield* found(false)).toMatchObject({ messages: [plain], titles: [plain] });
      const older = yield* found(true);
      expect(older.older).toEqual(expect.arrayContaining(own));
      expect(older.older).not.toContain(setup);
      expect((yield* found(false)).older).toEqual([plain]);

      // On a device that still needs its code, company work is not found, even by its person.
      const unconfirmed = yield* found(true).pipe(
        Effect.provideService(UnconfirmedCaller, Effect.succeed(true)),
        Effect.provideService(WorkspacePolicySource, (target) =>
          target.anyWorkspace || target.threadId === plain
            ? { deviceConfirmation: true }
            : undefined,
        ),
      );
      expect(unconfirmed).toMatchObject({ messages: [persona], titles: [persona] });
      expect(unconfirmed.older).not.toContain(plain);
      expect(unconfirmed.older).toContain(persona);
    }),
  );
});
