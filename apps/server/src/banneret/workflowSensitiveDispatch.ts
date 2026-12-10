import { resolveWorkspacePolicy } from "./workspacePolicy.ts";
import { type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as WorkflowForge from "../workflows/WorkflowForge.ts";
import { dispatchKind, knownDispatch, sensitiveApprovalRequired } from "./sensitiveActions.ts";
import { makeSensitiveCompletion, requestSensitiveDispatch } from "./sensitiveCards.ts";

type Operation = (
  ...args: readonly unknown[]
) => Effect.Effect<unknown, WorkflowForge.WorkflowForgeError>;

/** Put every forge action behind the workflow dispatch policy, including future additions. */
const guarded = <Group extends object>(here: EnvironmentId, group: string, service: Group): Group =>
  Object.fromEntries(
    Object.entries(service as Record<string, Operation>).map(([method, call]) => {
      const name = `${group}.${method}`;
      if (dispatchKind("workflow", name, {}) === "read") return [method, call];
      const dispatch: Operation = Effect.fn("Workflow.sensitiveDispatch")(function* (...args) {
        if (!knownDispatch("workflow", name))
          return yield* new WorkflowForge.WorkflowForgeError({ reason: sensitiveApprovalRequired });
        if (!(yield* resolveWorkspacePolicy("approvals", { environmentId: here })))
          return yield* call(...args);
        const snapshot = structuredClone(args);
        const outcome = yield* makeSensitiveCompletion;
        return yield* Effect.gen(function* () {
          const approved = yield* requestSensitiveDispatch(here, {
            surface: "workflow",
            name,
            title: `Workflow · ${name}`,
            target: { arguments: snapshot },
            completion: outcome.completion,
          }).pipe(
            Effect.mapError(
              (error) => new WorkflowForge.WorkflowForgeError({ reason: error.message }),
            ),
          );
          if (!approved)
            return yield* new WorkflowForge.WorkflowForgeError({
              reason: sensitiveApprovalRequired,
            });
          return yield* call(...snapshot);
        }).pipe(outcome.observe(() => null));
      });
      return [method, dispatch];
    }),
  ) as Group;

export const layer = Layer.effect(
  WorkflowForge.WorkflowForge,
  Effect.gen(function* () {
    const service = yield* WorkflowForge.WorkflowForge;
    const here = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
    return WorkflowForge.WorkflowForge.of({
      issues: guarded(here, "issues", service.issues),
      pullRequests: guarded(here, "pullRequests", service.pullRequests),
    });
  }),
).pipe(Layer.provide(WorkflowForge.layer));
