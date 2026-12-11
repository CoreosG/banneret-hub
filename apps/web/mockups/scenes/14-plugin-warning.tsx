import type { BanneretWorkspace } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { useEffect } from "react";

import {
  PluginVersionBadge,
  PluginVersionNote,
  PluginVersionRefusedError,
  type PluginVersionStatus,
} from "~/banneret/PluginVersionNotice";
import { openWorkspaceDialog, setActiveWorkspace } from "~/banneret/workspacesStore";
import { answerRpc, ENVIRONMENT_ID } from "../../test/fakeEnvironment";
import { byText, Inject } from "../Inject";
import type { Scene } from "../scene";
import { THREADS, threadPath } from "../world";

const sideProjects: BanneretWorkspace = {
  id: "ws-side-projects",
  name: "Side projects",
  kind: "solo",
  updatedAt: "2026-03-01T00:00:00.000Z",
  projectKeys: [
    `path:${ENVIRONMENT_ID}:/workspace/render`,
    `path:${ENVIRONMENT_ID}:/workspace/Notes`,
    `path:${ENVIRONMENT_ID}:/workspace/Docs`,
  ],
};

const PLUGINS = [
  {
    source: "team-tracker",
    description: "Tasks and search",
    auth: "Uses your own access token",
    capabilities: ["tasks", "search"],
  },
  {
    source: "notes-search",
    description: "Search and memory",
    auth: "Shared sign-in",
    capabilities: ["search", "memory"],
  },
];

const SENTENCE: Record<PluginVersionStatus, string> = {
  retiring: "Plugin contract version 1 is deprecated. This Hub accepts it until 2027-06-30.",
  refused: "This plugin uses contract version 1. This Hub accepts versions 2 to 2.",
};

/** The dialog's own list entry for a plugin. */
const entry = (name: string) => byText("fieldset strong", name)?.parentElement;

function Layer({ state }: { readonly state: string }) {
  useEffect(() => openWorkspaceDialog({ kind: "manage", workspaceId: sideProjects.id }), []);
  const status = state === "warning" ? "retiring" : state === "refused" ? "refused" : null;
  return (
    <>
      {status ? (
        <>
          <Inject anchor={() => entry("team-tracker")?.querySelector("strong")} place="after">
            <PluginVersionBadge status={status} />
          </Inject>
          <Inject anchor={() => entry("team-tracker")?.querySelector("p")} place="after">
            <PluginVersionNote
              status={status}
              until="30 June 2027"
              serverSentence={SENTENCE[status]}
            />
          </Inject>
        </>
      ) : null}
      {state === "addError" ? (
        <Inject anchor={() => byText("button", "Add a plugin by URL")} place="before">
          <PluginVersionRefusedError />
        </Inject>
      ) : null}
    </>
  );
}

const scene: Scene = {
  path: () => threadPath(THREADS.header),
  setup: (state) => {
    const workspaces = { workspaces: [sideProjects] };
    answerRpc("banneretWorkspaces.list", () => Effect.succeed(workspaces));
    answerRpc("banneretWorkspaces.put", () => Effect.succeed(workspaces));
    answerRpc("plugins.list", () => Effect.succeed(state === "empty" ? [] : PLUGINS));
    setActiveWorkspace(sideProjects.id);
  },
  Layer,
};
export default scene;
