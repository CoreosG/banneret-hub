import "../../index.css";

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { keepBrowserStorage } from "../test/browserStorage";
import { thread } from "./surface.testkit";
import { fakeWatch, NOW, usageFor, watchStatus } from "./setup.testkit";
import { SetupTab } from "./SetupTab";
import { forgetWatch, setWatchClient } from "./watchStore";

const allowed = vi.hoisted(() => ({ value: true }));
const usage = vi.hoisted(() => ({ value: undefined as unknown, person: true }));
vi.mock("./watchRpc", () => ({
  watchCommand: { permissionAtom: () => Atom.make(allowed.value) },
  rpcWatchClient: {},
}));
vi.mock("../usageGuard/store", () => ({
  useUsageGuard: () => usage.value as never,
  useCanChangeUsageGuard: () => usage.person,
}));

const role = {
  role: "main",
  environmentId: "desk",
  relayOrigin: "https://relay.test",
  projectId: null,
} as never;
const toggled = vi.fn();
function Tab({ folded = [] as string[], workspaceId = "company" }) {
  return (
    <div className="w-[24rem]">
      <SetupTab
        threadRef={thread}
        role={role}
        workspaceId={workspaceId}
        workspaceName={workspaceId === "personal" ? "Personal" : "Company workspace"}
        folded={folded}
        toggle={toggled}
        now={NOW}
      />
    </div>
  );
}
const mount = (props: Parameters<typeof Tab>[0] = {}) =>
  render(
    <RouterProvider
      router={
        createRouter({
          routeTree: createRootRoute({ component: () => <Tab {...props} /> }),
          history: createMemoryHistory({ initialEntries: ["/"] }),
        }) as never
      }
    />,
  );
const arrange = (
  status = watchStatus(),
  options: { allowed?: boolean; person?: boolean; workspace?: string } = {},
) => {
  allowed.value = options.allowed ?? true;
  usage.person = options.person ?? true;
  usage.value = usageFor(options.workspace ?? "company");
  const watch = fakeWatch(status);
  setWatchClient(watch.client);
  forgetWatch();
  toggled.mockClear();
  return watch;
};
/** Puts the transport and what was read back when the test ends. */
const cleanUp = (): Disposable => ({
  [Symbol.dispose]: () => {
    setWatchClient(null);
    forgetWatch();
  },
});

it("is Reactive by default: one line of explanation, no checks drawn, None for the last check", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  arrange();
  await using screen = await mount();
  await expect.element(screen.getByRole("radio", { name: "Reactive" })).toBeChecked();
  await expect.element(screen.getByText(/works only when you talk to it/)).toBeVisible();
  await expect.element(screen.getByText("None · Reactive")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /^Checks/ })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: /^Quiet hours/ }))
    .not.toBeInTheDocument();
});

it("turns Proactive on with the server's settings, and shows the checks it then runs", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const watch = arrange();
  await using screen = await mount();
  await screen.getByRole("radio", { name: "Proactive" }).click();
  await expect.poll(() => watch.saved.length).toBe(1);
  expect(watch.saved[0]).toMatchObject({ mode: "proactive", intervalMinutes: 10, notify: true });
  expect(watch.saved[0]!.triggers).toHaveLength(6);
  await expect.element(screen.getByRole("radio", { name: "Proactive" })).toBeChecked();
  await expect
    .element(screen.getByText(/The watcher is not an agent and uses no model usage/))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: /^Checks/ })).toBeVisible();
});

it("shows what is scheduled from the server's own times", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  arrange(watchStatus({ mode: "proactive" }, { waiting: "quiet_hours", pendingChanges: 2 }));
  await using screen = await mount();
  await expect.element(screen.getByText("2 min ago")).toBeVisible();
  await expect.element(screen.getByText("in 8 min")).toBeVisible();
  await expect.element(screen.getByText(/a pull request check failed/)).toBeVisible();
  await expect.element(screen.getByText("1 of 4")).toBeVisible();
  await expect
    .element(screen.getByText(/kept and sent as one wake when quiet hours end/))
    .toBeVisible();
  await expect.element(screen.getByText(/2 changes are kept for the next wake/)).toBeVisible();
});

it("saves a changed interval, check, quiet hours, wake cap and notification", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const watch = arrange(watchStatus({ mode: "proactive" }));
  await using screen = await mount();
  await screen.getByLabelText("Check every").selectOptions("5");
  await expect.poll(() => watch.saved.at(-1)?.intervalMinutes).toBe(5);
  await screen.getByLabelText("Stuck tasks").click();
  await expect.poll(() => watch.saved.at(-1)?.triggers.includes("stuckTasks")).toBe(false);
  await screen.getByLabelText("Quiet hours", { exact: true }).click();
  await expect.poll(() => watch.saved.at(-1)?.quietHours).toEqual({ start: "22:00", end: "07:00" });
  await screen.getByLabelText("Most wakes per hour").selectOptions("2");
  await expect.poll(() => watch.saved.at(-1)?.maxWakesPerHour).toBe(2);
  await screen.getByLabelText("Notify me").click();
  await expect.poll(() => watch.saved.at(-1)?.notify).toBe(false);
});

it("will not save quiet hours that start and end together, or a Proactive mode with no check", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const watch = arrange(
    watchStatus({
      mode: "proactive",
      quietHours: { start: "22:00", end: "07:00" },
      triggers: ["mentions"],
    }),
  );
  await using screen = await mount();
  await screen.getByLabelText("Quiet hours to").fill("22:00");
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Quiet hours start and end at the same time.");
  await screen.getByLabelText("Mentions").click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Choose at least one check.");
  expect(watch.saved).toEqual([]);
});

it("leaves out a check the machine has nothing to read for, and says so", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  arrange(watchStatus({ mode: "proactive" }, { unavailable: ["approvals"] }), {
    workspace: "personal",
  });
  await using screen = await mount({ workspaceId: "personal" });
  await expect.element(screen.getByText("Nothing to read here")).toBeVisible();
});

it("shows values, not controls, to a session that is not a verified person's or cannot operate", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  for (const options of [{ person: false }, { allowed: false }]) {
    arrange(
      watchStatus({ mode: "proactive", quietHours: { start: "22:00", end: "07:00" } }),
      options,
    );
    await using screen = await mount();
    await expect.element(screen.getByText("Mode: Proactive")).toBeVisible();
    await expect.element(screen.getByText("22:00 to 07:00")).toBeVisible();
    await expect.element(screen.getByText("10 minutes")).toBeVisible();
    await expect.element(screen.getByRole("radio")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("switch")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
    await expect.element(screen.getByText(/Only you can change the mode/)).toBeVisible();
  }
});

it("shows the server's refusal plainly when it turns a change down", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const watch = arrange();
  watch.refuseWith("not_a_person");
  await using screen = await mount();
  await screen.getByRole("radio", { name: "Proactive" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Only you can change this, from the Hub.");
});

it("says the mode could not be read, and draws no guessed mode", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  arrange().breakReads();
  await using screen = await mount();
  await expect.element(screen.getByText(/The mode could not be read/)).toBeVisible();
  await expect.element(screen.getByRole("radio", { name: "Reactive" })).not.toBeInTheDocument();
});

it("shows each account the workspace uses as a bar with its ticks, and no money", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  arrange();
  await using screen = await mount();
  await expect.element(screen.getByRole("meter", { name: "Claude usage" }).first()).toBeVisible();
  await expect.element(screen.getByText(/Provided by your company. Read-only./)).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Usage guard settings" })).toBeVisible();
  // A guard that is off draws no bar.
  await expect.element(screen.getByText("Gemini")).not.toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/[$€£]\s?\d|\d\s?(USD|EUR|dollars?)/i);
});

it("folds a section through the panel's own memory", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  arrange();
  await using screen = await mount({ folded: ["usage"] });
  await expect
    .element(screen.getByRole("button", { name: /^Usage/ }))
    .toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: /^Mode/ }).click();
  expect(toggled).toHaveBeenCalledWith("mode");
});
