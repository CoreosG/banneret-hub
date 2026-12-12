import "../index.css";

import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useEffect } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { Route } from "../routes/_chat.index";
import {
  readProject,
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useVisibleThreadShells,
} from "../state/entities";
import { useConnectedEnvironmentIds, useEnvironments } from "../state/environments";
import { useWorkspacesStore } from "./workspacesStore";

vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });

function Committed({ onCommit }: { readonly onCommit: () => void }) {
  useEffect(onCommit, [onCommit]);
  return null;
}

const environmentId = EnvironmentId.make("desk");
const noProject = {
  id: ProjectId.make("home"),
  environmentId,
  title: "No project",
  workspaceRoot: "/home/ada/.banneret/scratch",
  isScratch: true,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

it("Home opens no draft while the cached thread list shows and no machine is connected yet", async () => {
  using stack = new DisposableStack();
  // The page loads with the thread list from the browser's cache, before any machine connects, so
  // no workspace list has answered and the saved Solo workspace still reads as Default.
  const startDraft = vi.fn(async () => ({ draftId: "draft" }));
  stack.use(vi.mocked(useNewThreadHandler).mockReturnValue(startDraft as never));
  stack.use(vi.mocked(useAllEnvironmentShellsBootstrapped).mockReturnValue(true));
  stack.use(vi.mocked(useProjects).mockReturnValue([noProject] as never));
  stack.use(vi.mocked(useVisibleThreadShells).mockReturnValue([]));
  stack.use(vi.mocked(readProject).mockReturnValue(noProject as never));
  stack.use(
    vi.mocked(useEnvironments).mockReturnValue({ environments: [], isReady: true } as never),
  );
  const connected = vi.mocked(useConnectedEnvironmentIds).mockReturnValue([]);
  stack.use(connected);
  stack.use(
    vi
      .spyOn(Route, "useRouteContext")
      .mockReturnValue({ authGateState: { status: "authenticated" } } as never),
  );
  useWorkspacesStore.setState({ byEnvironment: {} });
  stack.defer(() => useWorkspacesStore.setState({ byEnvironment: {} }));
  const Home = Route.options.component!;

  // The route's code loads first. The marker commits with Home, after Home's own effects ran.
  const committed = vi.fn();
  await using _screen = await render(
    <>
      <Home />
      <Committed onCommit={committed} />
    </>,
  );
  await vi.waitFor(() => expect(committed).toHaveBeenCalled());
  expect(startDraft).not.toHaveBeenCalled();

  // Once the machine connects and its workspace list answers, Home opens the draft.
  connected.mockReturnValue([environmentId]);
  useWorkspacesStore.setState({ byEnvironment: { [environmentId]: [] } });
  await vi.waitFor(() => expect(startDraft).toHaveBeenCalledTimes(1));
});
