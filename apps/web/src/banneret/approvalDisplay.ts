import { type CallApproval, EnvironmentId, ThreadId } from "@t3tools/contracts";

const objectValue = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export function approvalDisplay(call: CallApproval) {
  let value: unknown;
  try {
    value = JSON.parse(call.args);
  } catch {
    value = undefined;
  }
  const outer = objectValue(value);
  const wrapped = call.source === "banneret-local" || call.source === "banneret-background";
  const args = (wrapped ? objectValue(outer?.arguments) : undefined) ?? outer;
  const builtIn = (call.source === "banneret" || wrapped) && outer?.server === undefined;
  const environment = outer?.environmentId ?? args?.environmentId;
  const targetEnvironment = builtIn && typeof environment === "string" && environment.trim();
  const targetThread = builtIn && typeof args?.threadId === "string" && args.threadId.trim();
  return {
    details: value === undefined ? call.args : JSON.stringify(value, null, 2),
    environmentId: targetEnvironment ? EnvironmentId.make(targetEnvironment) : undefined,
    threadId: targetThread ? ThreadId.make(targetThread) : undefined,
    summary: (thread: string | undefined, machine: string) => {
      const threadName = thread ? `thread “${thread}”` : "a thread";
      if (builtIn) {
        switch (call.name) {
          case "t3_thread_interrupt":
            return `${args?.stop === true ? "Stop" : "Interrupt"} ${threadName} on ${machine}`;
          case "t3_thread_send":
            return `Send a message to ${threadName} on ${machine}`;
          case "t3_thread_send_attachments":
            return `Send attachments to ${threadName} on ${machine}`;
          case "banneret_chat_post":
            return "Post a chat message";
          case "t3_project_delete":
            return `Delete a project on ${machine}`;
          case "orchestrator.handoff": {
            if (args?.role !== "main") break;
            const become = `Make ${thread ? threadName : "this thread"} your main orchestrator`;
            return typeof args.replaces === "string"
              ? `${become} instead of “${args.replaces}”`
              : become;
          }
        }
      }
      const name = call.name.replace(/^(banneret|t3)_/, "").replace(/[_.-]+/g, " ");
      return name ? `Run ${name}` : "Run a tool";
    },
  };
}
