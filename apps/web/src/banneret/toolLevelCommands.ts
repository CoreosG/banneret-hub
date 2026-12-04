import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../connection/runtime";

/** A thread's tool access per source; the orchestrator setup sets the main thread's level. */
export const toolLevelCommands = {
  list: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "Read thread tool levels",
    tag: "plugins.levels",
  }),
  save: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "Change thread tool level",
    tag: "plugins.setLevel",
  }),
};
