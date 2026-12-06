import { render } from "../../test/render";
import { CROSS_WORKSPACE_WS_METHODS, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { PeerGrantsSection } from "./CrossWorkspaceAccess";
import "~/index.css";

const respond = vi.hoisted(() => vi.fn());
const mayRevoke = vi.hoisted(() => ({ value: true }));
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...original,
    createEnvironmentRpcCommand: (
      ...args: Parameters<typeof original.createEnvironmentRpcCommand>
    ) =>
      args[1].tag.startsWith("server.banneretPeerGrant")
        ? {
            tag: args[1].tag,
            permissionAtom: () =>
              Atom.make(args[1].tag.endsWith("Revoke") ? mayRevoke.value : true),
          }
        : original.createEnvironmentRpcCommand(...args),
    runAtomCommand: respond,
  };
});

const environmentId = EnvironmentId.make("local");
const grant = {
  linkId: "link-1",
  linkLabel: "T3 Code · Laptop",
  environmentId: EnvironmentId.make("laptop"),
  environmentLabel: "Laptop",
  threadId: ThreadId.make("remote-orchestrator"),
  title: "Plan the release",
};

function machine() {
  const grants = [
    grant,
    {
      ...grant,
      linkLabel: null,
      environmentLabel: null,
      threadId: ThreadId.make("t2"),
      title: null,
    },
  ];
  respond.mockReset();
  respond.mockImplementation(async (_registry, { tag }, { input }) => {
    if (tag === CROSS_WORKSPACE_WS_METHODS.list) return { _tag: "Success", value: [...grants] };
    if (tag === CROSS_WORKSPACE_WS_METHODS.revoke) {
      grants.splice(
        grants.findIndex((row) => row.threadId === input.threadId),
        1,
      );
      return { _tag: "Success", value: undefined };
    }
    throw new Error(tag);
  });
}

it("lists linked threads that hold a grant here and revokes one", async () => {
  machine();
  mayRevoke.value = true;
  await using _screen = await render(<PeerGrantsSection environmentId={environmentId} />);
  await expect.element(page.getByText("Plan the release")).toBeVisible();
  await expect
    .element(page.getByText("T3 Code · Laptop · Laptop · link link-1 · remote-orchestrator"))
    .toBeVisible();
  // A thread that has not called yet, on a link that ended, is named by its ids.
  await expect.element(page.getByText("Ended link · laptop · link link-1")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Revoke" }).first());
  await expect.element(page.getByText("Plan the release")).not.toBeInTheDocument();
  expect(respond).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ tag: CROSS_WORKSPACE_WS_METHODS.revoke }),
    { environmentId, input: { linkId: grant.linkId, threadId: grant.threadId } },
  );
  await expect.element(page.getByText("t2", { exact: true })).toBeVisible();
});

it("offers no Revoke without access rights", async () => {
  machine();
  mayRevoke.value = false;
  await using _screen = await render(<PeerGrantsSection environmentId={environmentId} />);
  await expect.element(page.getByText("Plan the release")).toBeVisible();
  expect(page.getByRole("button", { name: "Revoke" }).elements()).toHaveLength(0);
});
