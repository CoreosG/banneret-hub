import type { BanneretWorkspace } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { useEffect } from "react";

import {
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
  refused: "This plugin uses contract version 1. This Hub accepts version 2.",
};

/** What the server's list says, with the first plugin on an old version where the state has one. */
function listed(state: string) {
  if (state === "empty") return [];
  const status = state === "warning" ? "retiring" : state === "refused" ? "refused" : null;
  if (!status) return PLUGINS;
  const [old, ...rest] = PLUGINS;
  return [
    {
      ...old,
      versionStatus: status,
      warning: SENTENCE[status],
      ...(status === "retiring" && { worksUntil: "2027-06-30" }),
    },
    ...rest,
  ];
}

function Layer({ state }: { readonly state: string }) {
  useEffect(() => {
    openWorkspaceDialog({ kind: "manage", workspaceId: sideProjects.id });
    const observer = new MutationObserver(selectPlugins);
    function selectPlugins() {
      const button = byText('[aria-label="Workspace settings"] button', "Plugins");
      if (button instanceof HTMLButtonElement) {
        observer.disconnect();
        button.click();
      }
    }
    observer.observe(document.body, { childList: true, subtree: true });
    selectPlugins();
    return () => observer.disconnect();
  }, []);
  // The refusal shows only after a failed add, so the fixture places it itself.
  return state === "addError" ? (
    <Inject anchor={() => byText("button", "Review plugin")} place="before">
      <PluginVersionRefusedError detail={SENTENCE.refused} />
    </Inject>
  ) : null;
}

const scene: Scene = {
  path: () => threadPath(THREADS.header),
  setup: (state) => {
    const workspaces = { workspaces: [sideProjects] };
    answerRpc("banneretWorkspaces.list", () => Effect.succeed(workspaces));
    answerRpc("banneretWorkspaces.put", () => Effect.succeed(workspaces));
    answerRpc("plugins.list", () => Effect.succeed(listed(state)));
    setActiveWorkspace(sideProjects.id);
  },
  Layer,
};
export default scene;
