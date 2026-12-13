import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import {
  forgetOpenItems,
  setOpenItemsClient,
  useOpenItems,
  type OpenItem,
  type OpenItemsClient,
} from "./openItems";
import { item } from "./surface.testkit";

async function mount(client: OpenItemsClient) {
  setOpenItemsClient(client);
  let current: ReturnType<typeof useOpenItems>;
  function Probe() {
    current = useOpenItems("desk", "w1");
    return null;
  }
  const view = await render(<Probe />, { router: false });
  return {
    read: () => current,
    rerender: () => view.rerender(<Probe />),
    async [Symbol.asyncDispose]() {
      await view[Symbol.asyncDispose]();
      setOpenItemsClient(null);
      forgetOpenItems();
    },
  };
}

it("keeps a new dismissal when an older history request finishes", async () => {
  const history = Promise.withResolvers<OpenItem[]>();
  const question = item();
  const dismissed = item({ status: "dismissed", updated: false });
  await using panel = await mount({
    list: async (_env, _workspace, show) => (show === "open" ? [question] : history.promise),
    act: async () => dismissed,
  });
  await expect.poll(() => panel.read().items.length).toBe(1);
  const loading = panel.read().loadClosed();
  await panel.read().act(question, "dismiss");
  await expect.poll(() => panel.read().closed.length).toBe(1);
  history.resolve([]);
  await loading;
  await expect.poll(() => panel.read().closedState).toBe("ready");
  expect(panel.read().closed).toEqual([dismissed]);
  expect(panel.read().items).toEqual([]);
});

it("removes the active copy when history shows a decision from another window", async () => {
  const question = item();
  const dismissed = item({ status: "dismissed", updated: false });
  await using panel = await mount({
    list: async (_env, _workspace, show) => (show === "open" ? [question] : [dismissed]),
    act: async () => question,
  });
  await expect.poll(() => panel.read().items.length).toBe(1);
  await panel.read().open(question);
  await panel.read().loadClosed();
  await expect.poll(() => panel.read().closed.length).toBe(1);
  expect(panel.read().items).toEqual([]);
  expect(panel.read().details[question.id]).toBeUndefined();
});

it("does not bring back an answered item when an earlier detail read arrives late", async () => {
  const reading = Promise.withResolvers<OpenItem>();
  const question = item();
  const answered = item({ status: "answered", updated: false });
  await using panel = await mount({
    list: async () => [question],
    act: async ({ action }) => (action === "open" ? reading.promise : answered),
  });
  await expect.poll(() => panel.read().items.length).toBe(1);
  const pending = panel.read().open(question);
  await panel.read().act(question, "answer", { text: "Keep it" });
  await expect.poll(() => panel.read().closed.length).toBe(1);
  reading.resolve(question);
  await pending;
  await panel.rerender();
  expect(panel.read().items).toEqual([]);
  expect(panel.read().closed).toEqual([answered]);
});

it("honors a closure discovered by opening the item in another window's old list", async () => {
  const question = item();
  const answered = item({ status: "answered", updated: false });
  await using panel = await mount({
    list: async () => [question],
    act: async () => answered,
  });
  await expect.poll(() => panel.read().items.length).toBe(1);
  await panel.read().open(question);
  await expect.poll(() => panel.read().closed).toEqual([answered]);
  expect(panel.read().items).toEqual([]);
});

it("ignores a slow open list after a newer history read showed the question was answered", async () => {
  const loading = Promise.withResolvers<OpenItem[]>();
  const question = item();
  const answered = item({ status: "answered", updated: false });
  await using panel = await mount({
    list: async (_env, _workspace, show) => (show === "open" ? loading.promise : [answered]),
    act: async () => answered,
  });
  await panel.read().loadClosed();
  await expect.poll(() => panel.read().closed.length).toBe(1);
  loading.resolve([question]);
  await expect.poll(() => panel.read().openState).toBe("ready");
  expect(panel.read().items).toEqual([]);
  expect(panel.read().closed).toEqual([answered]);
});
