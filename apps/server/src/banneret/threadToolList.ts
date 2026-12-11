// Banneret Hub: a thread's tool list shows only the servers its sessions get, so one of the person's
// that a launch leaves out (companyServerNames.ts, plugins/session.ts) is not in it. With no Hub
// server, as upstream.
import type { AgentToolsList, OrchestrationV2AppThread, ServerSettings } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import {
  environmentReferenceNames,
  expandEnvironmentReferences,
} from "../mcp/mcpEnvironmentReferences.ts";
import { readLoginShellVariables } from "../os-jank.ts";
import { standsInForHub } from "./companyServerNames.ts";
import { serversAddedTo } from "./plugins/session.ts";

export const threadToolList = Effect.fn("Banneret.threadToolList")(function* (
  list: AgentToolsList,
  settings: ServerSettings,
  thread: OrchestrationV2AppThread,
) {
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const added = yield* serversAddedTo(thread, environmentId);
  // Such a session gets none of the person's servers.
  if (added === null) return { ...list, mcpServers: [] };
  if (Object.keys(added).length === 0) return list;
  const own = Object.entries(
    resolveProjectSettings(settings, thread.projectId).settings.mcpServers,
  ).map(([name, { transport }]) => ({ name, transport }));
  // A launch compares addresses with `${VAR}` filled in.
  const names = environmentReferenceNames(own);
  const environment = yield* HostProcess.Environment;
  const shell: Partial<Record<string, string>> = yield* readLoginShellVariables(
    names.filter((name) => environment[name] === undefined),
  );
  const expanded = expandEnvironmentReferences(own, (name) => environment[name] ?? shell[name]);
  const leftOut = new Set(
    [...own, ...expanded.servers]
      .filter((server) => standsInForHub(server, added))
      .map((server) => server.name),
  );
  return { ...list, mcpServers: list.mcpServers.filter((server) => !leftOut.has(server.name)) };
});
