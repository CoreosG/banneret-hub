import { EnvironmentId, type BanneretWorkspace } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../index.css";
import { render } from "../../test/render";
import { SidebarProvider } from "../components/ui/sidebar";
import { enrolmentRpc, storeEnrolmentView, useEnrolmentStore } from "./enrolmentStore";
import { storeFeatureSettings, useFeatureChoices } from "./featuresStore";
import { PoolPage } from "./PoolPage";
import { keepBrowserStorage } from "./test/browserStorage";
import { useWorkspacesStore } from "./workspacesStore";

const { useEnterpriseFeed } = vi.hoisted(() => ({ useEnterpriseFeed: vi.fn() }));
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("../state/session", async (load) => ({
  ...(await load<typeof import("../state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("./useEnterpriseFeed", () => ({ useEnterpriseFeed }));

const env = EnvironmentId.make("desk");
const relayOrigin = "https://relay.example.com";
const workspace: BanneretWorkspace = {
  id: "ent-0123456789abcdef",
  name: "Example Company",
  kind: "enterprise",
  updatedAt: "2030-01-01T22:00:00Z",
  projectKeys: [],
  relay: { origin: relayOrigin, displayName: "Example Company" },
};

function joined(stack: DisposableStack, sharedMachines: boolean) {
  stack.use(keepBrowserStorage());
  const workspaces = useWorkspacesStore.getState();
  const enrolment = useEnrolmentStore.getState();
  const features = useFeatureChoices.getState();
  stack.defer(() => {
    useWorkspacesStore.setState(workspaces);
    useEnrolmentStore.setState(enrolment);
    useFeatureChoices.setState(features, true);
  });
  useWorkspacesStore.setState({ local: [workspace], byEnvironment: {}, activeId: workspace.id });
  storeFeatureSettings(env, {
    choices: [{ workspaceId: workspace.id, feature: "sharedMachines", enabled: sharedMachines }],
  });
  const view = {
    state: "configured",
    workspaceId: workspace.id,
    relayOrigin,
    displayName: workspace.name,
    machineId: "company-machine",
    me: {
      login: "person-a",
      id: "person-a",
      role: { id: "founder", name: "Founder" },
      permissions: ["hub.pool"],
      admission: "member",
    },
  } as const;
  storeEnrolmentView(env, view);
  vi.mocked(useEnterpriseFeed).mockReturnValue({
    environmentId: env,
    target: { environmentId: env, relayOrigin },
    workspace,
    enrolment: view,
    feed: { sections: ["pool"] },
  });
}

const show = () =>
  render(
    <SidebarProvider>
      <PoolPage />
    </SidebarProvider>,
  );

it("says why Pool could not be read instead of waiting for it", async () => {
  using stack = new DisposableStack();
  joined(stack, true);
  const read = vi
    .spyOn(enrolmentRpc, "pool")
    .mockResolvedValue({ ok: false, message: "This feature is off in this workspace." });
  stack.defer(() => read.mockRestore());
  await using _screen = await show();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Could not read Pool: This feature is off in this workspace.");
  await expect.element(page.getByText("Waiting for pool resources.")).not.toBeInTheDocument();
});

it("says Shared machines are off rather than waiting, and reads nothing", async () => {
  using stack = new DisposableStack();
  joined(stack, false);
  const read = vi.spyOn(enrolmentRpc, "pool");
  stack.defer(() => read.mockRestore());
  await using _screen = await show();
  await expect
    .element(page.getByText("Shared machines are off for Example Company."))
    .toBeVisible();
  await expect.element(page.getByText("Waiting for pool resources.")).not.toBeInTheDocument();
  expect(read).not.toHaveBeenCalled();
});
