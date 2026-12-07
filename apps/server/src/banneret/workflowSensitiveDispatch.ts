import { type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as WorkflowForge from "../workflows/WorkflowForge.ts";
import { dispatchKind, sensitiveApprovalRequired } from "./sensitiveActions.ts";
import { requestSensitiveDispatch } from "./sensitiveCards.ts";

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
        const snapshot = structuredClone(args);
        if (
          !(yield* requestSensitiveDispatch(here, {
            surface: "workflow",
            name,
            title: `Workflow · ${name}`,
            target: { arguments: snapshot },
          }))
        )
          return yield* new WorkflowForge.WorkflowForgeError({
            reason: sensitiveApprovalRequired,
          });
        return yield* call(...snapshot);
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
