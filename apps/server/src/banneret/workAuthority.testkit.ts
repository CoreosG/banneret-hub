import {
  CommandId,
  type OrchestrationV2DomainEvent,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sqlite from "../persistence/Sqlite.ts";
import { VerifiedInputAuthor } from "./messageProvenance.ts";
import { openWorkAuthority, stampWorkAuthority } from "./workAuthority.ts";

export const recordTestPersonAuthority = (threadId: ThreadId, runId: RunId) =>
  Effect.gen(function* () {
    const authority = yield* openWorkAuthority();
    const event = yield* stampWorkAuthority(
      {
        type: "message.dispatch",
        threadId,
        commandId: CommandId.make(`test:person:${runId}`),
      } as never,
      {
        type: "run.created",
        threadId,
        runId,
        payload: { id: runId },
      } as OrchestrationV2DomainEvent,
    );
    yield* authority.record([event]);
  }).pipe(Effect.provideService(VerifiedInputAuthor, "user"));

export const verifiedWorkDatabase = (threadId: ThreadId, runId: RunId) =>
  Layer.effectDiscard(recordTestPersonAuthority(threadId, runId)).pipe(
    Layer.provideMerge(Sqlite.layerMemory),
  );
