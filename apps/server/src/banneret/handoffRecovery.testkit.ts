import { CommandId, type EnvironmentId, ProjectId, type ThreadId } from "@t3tools/contracts";

/** An outbound hand-off whose receiver must be checked again after a restart. */
export const recoverRefusedHandoff = (threadId: ThreadId, environmentId: EnvironmentId) =>
  ({
    type: "thread.handoff.update",
    commandId: CommandId.make("command:handoff:recover-refusal"),
    threadId,
    expected: null,
    handoff: {
      state: "departing",
      handoffId: "recover-refusal",
      environmentId,
      label: "Box",
      projectId: ProjectId.make("project:box"),
      confirmingImport: true,
    },
  }) as const;
