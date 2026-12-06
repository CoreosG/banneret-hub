import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const run = vi.hoisted(() => vi.fn());
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  createEnvironmentRpcCommand: (_runtime: unknown, options: { tag: string }) => options,
  runAtomCommand: run,
}));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../rpc/atomRegistry", () => ({ appAtomRegistry: {} }));

import { rpcOpenItemsClient } from "./openItemsRpc";

const page = (ids: string[], nextCursor: string | null) => ({
  _tag: "Success",
  value: { items: ids.map((id) => ({ id })), nextCursor },
});

describe("reading open items", () => {
  beforeEach(() => run.mockReset());

  it("follows the cursor through every page, so a pending decision never falls off the first", async () => {
    run
      .mockResolvedValueOnce(page(["a", "b"], "c1"))
      .mockResolvedValueOnce(page(["c"], "c2"))
      .mockResolvedValueOnce(page(["d"], null));
    const items = await rpcOpenItemsClient.list("desk", "w1", "open");
    expect(items.map((item) => item.id)).toEqual(["a", "b", "c", "d"]);
    const inputs = run.mock.calls.map(([, , call]) => call.input);
    expect(inputs).toEqual([
      { workspaceId: "w1", show: "open", limit: 100 },
      { workspaceId: "w1", show: "open", limit: 100, cursor: "c1" },
      { workspaceId: "w1", show: "open", limit: 100, cursor: "c2" },
    ]);
  });

  it("asks for closed items separately", async () => {
    run.mockResolvedValueOnce(page(["x"], null));
    await rpcOpenItemsClient.list("desk", "w1", "closed");
    expect(run.mock.calls[0]?.[2].input).toMatchObject({ show: "closed" });
  });
});
