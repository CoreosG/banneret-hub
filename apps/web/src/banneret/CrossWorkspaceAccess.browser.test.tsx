import { render } from "../../test/render";
import {
  type BanneretPersonRequest,
  CROSS_WORKSPACE_WS_METHODS,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { PeerGrantsSection } from "./CrossWorkspaceAccess";
import "~/index.css";

vi.mock("./grantSigningKey", () => ({
  copyGrantDeviceKey: async () => {},
  signWorkspaceApproval: async () => ({ deviceKey: "test-device", signature: "test-signature" }),
}));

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
            permissionAtom: () => Atom.make(args[1].tag.endsWith("Act") ? mayRevoke.value : true),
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

const waitingRequest = {
  id: "r1",
  action: "grant" as const,
  threadId: ThreadId.make("local-orchestrator"),
  threadTitle: "Orchestrator",
  linkId: null,
  linkLabel: null,
  environmentId: null,
  createdAt: "2026-12-06T10:00:00Z",
  expiresAt: "2026-12-07T10:00:00Z",
};
const revokeRequest = { ...waitingRequest, id: "r2", action: "revoke" as const, canRestore: true };

/** `open` requests this session may read; `hidden` more that it may only count. */
function machine(open: ReadonlyArray<BanneretPersonRequest> = [], hidden = 0, person = true) {
  const grants = [
    grant,
    {
      ...grant,
      linkLabel: null,
      environmentLabel: "Build server",
      threadId: ThreadId.make("t2"),
      title: "Release notes",
    },
  ];
  const requests = [...open];
  respond.mockReset();
  respond.mockImplementation(async (_registry, { tag }, { input }) => {
    if (tag === CROSS_WORKSPACE_WS_METHODS.list)
      return {
        _tag: "Success",
        value: person
          ? {
              grantsEnabled: true,
              person,
              grants: [...grants],
              requests: [...requests],
              incoming: [],
              waiting: requests.length + hidden,
            }
          : {
              grantsEnabled: true,
              person,
              grants: [],
              requests: [],
              incoming: [],
              waiting: requests.length + hidden,
            },
      };
    if (tag === CROSS_WORKSPACE_WS_METHODS.act) {
      if (input.kind === "revoke") {
        grants.splice(
          grants.findIndex((row) => row.threadId === input.threadId),
          1,
        );
        return { _tag: "Success", value: null };
      }
      requests.splice(
        requests.findIndex((row) => row.id === input.id),
        1,
      );
      return {
        _tag: "Success",
        value: { state: input.decision === "confirm" ? "confirmed" : "declined" },
      };
    }
    throw new Error(tag);
  });
}

it("hides the section on a machine whose policy leaves grants off", async () => {
  const off = EnvironmentId.make("no-policy");
  machine();
  const withPolicy = respond.getMockImplementation()!;
  respond.mockImplementation(async (registry, command, request) =>
    request.environmentId === off
      ? {
          _tag: "Success",
          value: {
            grantsEnabled: false,
            person: true,
            grants: [],
            requests: [],
            incoming: [],
            waiting: 0,
          },
        }
      : withPolicy(registry, command, request),
  );
  // The second section's rows appearing shows both machines have answered.
  await using _screen = await render(
    <>
      <PeerGrantsSection environmentId={off} />
      <PeerGrantsSection environmentId={environmentId} />
    </>,
  );
  await expect.element(page.getByText("Plan the release")).toBeVisible();
  expect(page.getByText("Cross-workspace access", { exact: true }).elements()).toHaveLength(1);
  expect(page.getByText("Loading grants…").elements()).toHaveLength(0);
});

it("names an untitled grant and request by host and thread id", async () => {
  respond.mockReset();
  respond.mockResolvedValue({
    _tag: "Success",
    value: {
      grantsEnabled: true,
      person: true,
      grants: [{ ...grant, title: null }],
      requests: [
        {
          ...waitingRequest,
          threadId: ThreadId.make("unnamed-request"),
          threadTitle: null,
          environmentLabel: "Build server",
          linkId: "link-9",
        },
      ],
      incoming: [],
      waiting: 1,
    },
  });
  await using _screen = await render(<PeerGrantsSection environmentId={environmentId} />);
  await expect.element(page.getByText("remote-orchestrator", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Laptop", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("Give cross-workspace access: unnamed-request"))
    .toBeVisible();
  await expect.element(page.getByText("Build server", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Thread title unavailable")).not.toBeInTheDocument();
});

it("lists linked threads that hold a grant here and revokes one", async () => {
  machine();
  mayRevoke.value = true;
  await using _screen = await render(<PeerGrantsSection environmentId={environmentId} />);
  await expect.element(page.getByText("Plan the release")).toBeVisible();
  await expect.element(page.getByText("Laptop", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Build server", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Release notes")).toBeVisible();
  await expect.element(page.getByText("t2", { exact: true })).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Revoke" }).first());
  await expect.element(page.getByText("Plan the release")).not.toBeInTheDocument();
  expect(respond).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ tag: CROSS_WORKSPACE_WS_METHODS.act }),
    { environmentId, input: { kind: "revoke", linkId: grant.linkId, threadId: grant.threadId } },
  );
  await expect.element(page.getByText("Release notes")).toBeVisible();
});

it("offers no Revoke without access rights", async () => {
  machine();
  mayRevoke.value = false;
  await using _screen = await render(<PeerGrantsSection environmentId={environmentId} />);
  await expect.element(page.getByText("Plan the release")).toBeVisible();
  expect(page.getByRole("button", { name: "Revoke" }).elements()).toHaveLength(0);
});

it("shows grant and revocation cards and sends a signed confirmation or restoration", async () => {
  machine([waitingRequest, revokeRequest, { ...revokeRequest, id: "r3", canRestore: false }]);
  mayRevoke.value = true;
  await using _screen = await render(<PeerGrantsSection environmentId={environmentId} />);
  const rows = page.getByTestId("person-request");
  await expect.element(rows.first()).toBeVisible();
  expect(rows.elements()).toHaveLength(3);
  expect(page.getByRole("button", { name: "Restore" }).elements()).toHaveLength(1);
  await expect.element(page.getByText("Waiting for you").first()).toBeVisible();
  await expect.element(page.getByText("Revoked from the CLI · confirm or restore")).toBeVisible();
  await expect.element(page.getByText("Give cross-workspace access: Orchestrator")).toBeVisible();
  await expect
    .element(page.getByText("Take away cross-workspace access: Orchestrator").first())
    .toBeVisible();
  if (import.meta.env.VITE_LAYOUT_SHOTS)
    await page.screenshot({
      path: "../../../../.vitest-viewports/cross-workspace-waiting/settings-row.png",
    });
  await userEvent.click(page.getByRole("button", { name: "Confirm" }).first());
  expect(respond).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ tag: CROSS_WORKSPACE_WS_METHODS.act }),
    {
      environmentId,
      // The answer names what was on screen: the request's action and target.
      input: {
        kind: "decide",
        id: "r1",
        decision: "confirm",
        action: "grant",
        threadId: "local-orchestrator",
        linkId: null,
        proof: { deviceKey: "test-device", signature: "test-signature" },
      },
    },
  );
  await expect.poll(() => rows.elements().length).toBe(2);
  await userEvent.click(page.getByRole("button", { name: "Restore" }));
  expect(respond).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ tag: CROSS_WORKSPACE_WS_METHODS.act }),
    {
      environmentId,
      input: {
        kind: "decide",
        id: "r2",
        decision: "restore",
        action: "revoke",
        threadId: "local-orchestrator",
        linkId: null,
        proof: { deviceKey: "test-device", signature: "test-signature" },
      },
    },
  );
  await expect.poll(() => rows.elements().length).toBe(1);
  await expect.element(page.getByRole("button", { name: "Restore" })).not.toBeInTheDocument();
});

it("says a request waits, and offers no buttons, to a session that is not the person's", async () => {
  machine([], 1, false);
  mayRevoke.value = false;
  await using _screen = await render(<PeerGrantsSection environmentId={environmentId} />);
  await expect.element(page.getByText("1 request waiting for the person")).toBeVisible();
  // No grant, link or environment is named to a session that is not the person's.
  expect(page.getByText("Plan the release").elements()).toHaveLength(0);
  expect(page.getByText("No thread on another machine", { exact: false }).elements()).toHaveLength(
    0,
  );
  expect(page.getByTestId("person-request").elements()).toHaveLength(0);
  expect(page.getByRole("button", { name: "Confirm" }).elements()).toHaveLength(0);
});

it("shows a remote thread and its host and answers the exact request", async () => {
  const onLink = {
    ...waitingRequest,
    id: "r3",
    threadId: ThreadId.make("remote-orchestrator"),
    threadTitle: "Plan the launch",
    environmentLabel: "Laptop",
    linkId: "link-9",
    linkLabel: "T3 Code · Laptop",
    environmentId: EnvironmentId.make("laptop"),
  };
  machine([onLink]);
  mayRevoke.value = true;
  await using _screen = await render(<PeerGrantsSection environmentId={environmentId} />);
  await expect
    .element(page.getByText("Give cross-workspace access: Plan the launch"))
    .toBeVisible();
  await expect
    .element(page.getByTestId("person-request").getByText("Laptop", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByText(/link-9|remote-orchestrator/)).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Confirm" }));
  expect(respond).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ tag: CROSS_WORKSPACE_WS_METHODS.act }),
    {
      environmentId,
      input: {
        kind: "decide",
        id: "r3",
        decision: "confirm",
        action: "grant",
        threadId: "remote-orchestrator",
        linkId: "link-9",
        proof: { deviceKey: "test-device", signature: "test-signature" },
      },
    },
  );
});

it("shows a CLI request from a connected remote machine and sends the answer there", async () => {
  const remote = EnvironmentId.make("remote-hub");
  machine([waitingRequest]);
  mayRevoke.value = true;
  await using _screen = await render(<PeerGrantsSection environmentId={remote} />);
  await expect.element(page.getByText("Waiting for you")).toBeVisible();
  expect(respond).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ tag: CROSS_WORKSPACE_WS_METHODS.list }),
    { environmentId: remote, input: {} },
  );
  await userEvent.click(page.getByRole("button", { name: "Confirm" }));
  expect(respond).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ tag: CROSS_WORKSPACE_WS_METHODS.act }),
    expect.objectContaining({
      environmentId: remote,
      input: expect.objectContaining({ decision: "confirm" }),
    }),
  );
});

it("shows a request made from a terminal once the window is back", async () => {
  machine();
  await using _screen = await render(<PeerGrantsSection environmentId={environmentId} />);
  await expect.element(page.getByText("Plan the release")).toBeVisible();
  await expect.element(page.getByTestId("person-request")).not.toBeInTheDocument();

  // `banneret thread cross-workspace grant --link …` from a terminal, for a thread on the other machine.
  machine([
    {
      ...waitingRequest,
      id: "r3",
      threadId: ThreadId.make("remote-thread-0123456789"),
      threadTitle: null,
      linkId: "link-1",
      linkLabel: "T3 Code · Laptop",
      environmentId: EnvironmentId.make("laptop"),
      environmentLabel: "Laptop",
    },
  ]);
  window.dispatchEvent(new Event("focus"));
  const card = page.getByTestId("person-request");
  await expect.element(card).toBeVisible();
  await expect
    .element(card.getByRole("heading"))
    .toHaveTextContent("Give cross-workspace access: remote-thread-0123456789");
});
