import {
  BANNERET_RECIPE_WS_METHODS,
  BanneretRecipeError,
  CommandId,
  MessageId,
  ProjectId,
  RecipeSetupProposal,
  type RecipeSetupStart,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { modelForNewThread } from "../Orchestrator.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import type { RecipeAccess } from "./RecipeRpc.ts";

const Stored = Schema.fromJsonString(RecipeSetupProposal);
const encode = Schema.encodeSync(Stored);
const decode = Schema.decodeSync(Stored);
type Setup = typeof RecipeSetupStart.Type;
type SetupRow = Setup & { readonly proposal: string | null };

export const makeRecipeSetups = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_recipe_setups (
    threadId TEXT PRIMARY KEY NOT NULL, relayOrigin TEXT NOT NULL, conversationId TEXT NOT NULL,
    projectId TEXT NOT NULL, proposal TEXT
  )`.pipe(Effect.orDie);
  return {
    add: (input: Setup) =>
      sql`INSERT OR IGNORE INTO banneret_recipe_setups (threadId, relayOrigin, conversationId, projectId)
          VALUES (${input.threadId}, ${input.relayOrigin}, ${input.conversationId}, ${input.projectId})`.pipe(
        Effect.orDie,
        Effect.asVoid,
      ),
    read: (id: ThreadId) =>
      sql<SetupRow>`SELECT * FROM banneret_recipe_setups WHERE threadId = ${id}`.pipe(
        Effect.orDie,
        Effect.map(
          ([row]) =>
            row && { ...row, proposal: row.proposal === null ? null : decode(row.proposal) },
        ),
      ),
    propose: (id: ThreadId, proposal: RecipeSetupProposal) =>
      sql<{ threadId: string }>`UPDATE banneret_recipe_setups SET proposal = ${encode(proposal)}
        WHERE threadId = ${id} RETURNING threadId`.pipe(
        Effect.orDie,
        Effect.map((rows) => rows.length > 0),
      ),
  };
});

export const recipeSetupRpcHandlers = Effect.fnUntraced(function* (
  personSession: Effect.Effect<boolean>,
  access: RecipeAccess,
) {
  const setups = yield* makeRecipeSetups;
  const threads = yield* ThreadManagementService;
  const enrolment = yield* BanneretEnrolment;
  const person = Effect.flatMap(personSession, (verified) =>
    verified
      ? Effect.void
      : Effect.fail(
          new BanneretRecipeError({
            code: "not_person",
            message: "Only a person can open a recipe setup.",
          }),
        ),
  );
  const invalid = (message: string) => new BanneretRecipeError({ code: "invalid", message });
  return {
    [BANNERET_RECIPE_WS_METHODS.startSetup]: Effect.fn("BanneretRecipes.startSetup")(function* (
      input: Setup,
    ) {
      yield* person;
      if (!/^recipe-setup-[a-f0-9-]{36}$/.test(input.threadId)) {
        return yield* invalid("Invalid setup chat.");
      }
      if (
        !(yield* access.offered(input.relayOrigin)) ||
        !(yield* access.projectInWorkspace(input.relayOrigin, input.projectId))
      ) {
        return yield* invalid("Choose a project in this company's workspace.");
      }
      const relay = yield* enrolment.relay(input.relayOrigin);
      if (!relay) return yield* invalid("This machine has not joined the workspace.");
      yield* relay
        .signedChat(
          "GET",
          "conversations/" + encodeURIComponent(input.conversationId) + "/members?limit=1",
        )
        .pipe(Effect.mapError(() => invalid("This conversation is unavailable.")));
      yield* setups.add(input);
      const existing = yield* setups.read(input.threadId);
      if (
        existing &&
        (existing.relayOrigin !== input.relayOrigin ||
          existing.conversationId !== input.conversationId ||
          existing.projectId !== input.projectId)
      ) {
        return yield* invalid("This setup belongs to another conversation.");
      }
      const projectId = ProjectId.make(input.projectId);
      const { modelSelection } = yield* modelForNewThread(projectId).pipe(
        Effect.mapError(() => invalid("Choose a project with an available model.")),
      );
      const commandId = CommandId.make("create-" + input.threadId);
      const created = yield* threads.hasReceipt(commandId);
      const thread = yield* threads
        .getThreadShell(input.threadId)
        .pipe(Effect.mapError(() => invalid("Could not check the setup chat.")));
      if (
        thread &&
        (!created || thread.projectId !== projectId || thread.archivedAt || thread.deletedAt)
      ) {
        return yield* invalid("This setup chat already belongs to another project.");
      }
      if (!created) {
        yield* threads
          .dispatch({
            type: "thread.create",
            commandId,
            threadId: input.threadId,
            projectId,
            title: "Recipe setup",
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "agent",
            creationSource: "server",
          })
          .pipe(Effect.mapError(() => invalid("Could not create the setup chat.")));
      }
      const begin = CommandId.make("begin-" + input.threadId);
      if (yield* threads.hasReceipt(begin)) return;
      yield* threads
        .sendToThread({
          threadId: input.threadId,
          projectId,
          commandId: begin,
          messageId: MessageId.make("begin-" + input.threadId),
          modelSelection,
          text: "Help the owner set up a recipe. Ask a few questions about its job, posting and inputs. Use banneret_recipe_propose to fill the unsaved form. Ask the owner to review every field and save it from the form.",
          attachments: [],
          mode: "queue",
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(Effect.mapError(() => invalid("Could not start the setup chat.")));
    }),
    [BANNERET_RECIPE_WS_METHODS.readSetup]: Effect.fn("BanneretRecipes.readSetup")(
      function* (input: { readonly threadId: ThreadId }) {
        yield* person;
        if (!input.threadId.startsWith("recipe-setup-")) return null;
        const row = yield* setups.read(input.threadId);
        if (!row || !(yield* access.projectInWorkspace(row.relayOrigin, row.projectId)))
          return null;
        const thread = yield* threads
          .getThreadShell(input.threadId)
          .pipe(Effect.mapError(() => invalid("Could not read the setup chat.")));
        if (!thread || thread.projectId !== row.projectId || thread.archivedAt || thread.deletedAt)
          return null;
        return row;
      },
    ),
  };
});
