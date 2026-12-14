import {
  EnvironmentId,
  MEMORY_REMOTE_UNCONFIRMED,
  TaskLeaseError,
  ThreadId,
  type MemoryRelayCopyView,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Redacted from "effect/Redacted";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { MemoryCopies, MemoryCopiesUnchosen } from "./MemoryCopies";
import {
  expectClickable,
  expectNoOverlap,
  expectNoPageScroll,
  expectUnclipped,
  forEachViewport,
} from "./test/viewports";
import "~/index.css";

const respond = vi.hoisted(() => vi.fn());
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...original,
    createEnvironmentRpcCommand: (
      ...args: Parameters<typeof original.createEnvironmentRpcCommand>
    ) =>
      args[1].tag.startsWith("memory.")
        ? { tag: args[1].tag, permissionAtom: () => Atom.make(true) }
        : original.createEnvironmentRpcCommand(...args),
    runAtomCommand: respond,
  };
});

const PHRASE = "k7m2x-9q4ab-cdefg-hjk23-mnp45-rstuv";
const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("orchestrator") };

/** The Hub side of `memory.relayCopy`, in the states the server returns. */
function hub(start: MemoryRelayCopyView["state"]) {
  let state = start;
  const calls: Record<string, unknown>[] = [];
  respond.mockImplementation(async (_registry, { tag }, { input }) => {
    if (tag === "memory.repoSetting")
      return { _tag: "Success", value: { url: "", projects: false, enterprise: true, status: "" } };
    if (tag === "memory.gitCopyKey")
      return { _tag: "Success", value: { state: "off", status: "" } };
    if (tag !== "memory.relayCopy") return { _tag: "Success", value: null };
    calls.push(input);
    const view = (extra: Partial<MemoryRelayCopyView> = {}) => ({
      _tag: "Success",
      value: { state, status: state === "active" ? "Up to date." : "", ...extra },
    });
    switch (input.action) {
      case "setup":
        return view({ pendingId: "setup-1", phrase: Redacted.make(PHRASE) });
      case "confirm":
        state = "active";
        return view();
      case "unlock":
        return Redacted.value(input.phrase) === PHRASE
          ? view({
              pendingId: "restore-1",
              preview: { restore: 3, same: 1, review: 2, upload: 0, unreadable: 0 },
            })
          : view({ error: "This recovery phrase does not open the relay copy." });
      case "restore":
        state = "active";
        return view();
      case "pause":
        state = "paused";
        return view();
      default:
        return view();
    }
  });
  return calls;
}

/** The Hub side of `memory.setRepo`: asks once about an unchecked host, or refuses with its reason. */
function gitHub(refuse?: string) {
  hub("unavailable");
  const relay = respond.getMockImplementation()!;
  const saved: string[] = [];
  respond.mockImplementation(async (registry, command, args) => {
    if (command.tag === "memory.repoSetting" && saved.length)
      return {
        _tag: "Success",
        value: { url: saved[0], projects: false, enterprise: true, status: "" },
      };
    if (command.tag !== "memory.setRepo") return relay(registry, command, args);
    if (refuse)
      return {
        _tag: "Failure",
        cause: Cause.fail(new TaskLeaseError({ reason: "unavailable", detail: refuse })),
      };
    if (!args.input.privateConfirmed) return { _tag: "Success", value: MEMORY_REMOTE_UNCONFIRMED };
    saved.push(args.input.url);
    return { _tag: "Success", value: "Git copy enabled." };
  });
  return saved;
}

const ADDRESS = "ssh://me@host.example/srv/copy.git";

it("asks whether a repository it cannot check is private, then saves it", async () => {
  const saved = gitHub();
  await using screen = await render(<MemoryCopies {...ref} />);
  await screen.getByRole("textbox", { name: "Repository address" }).fill(ADDRESS);
  await screen.getByRole("button", { name: "Save" }).click();
  await screen.getByRole("button", { name: "Yes, it's private" }).click();
  await expect.poll(() => saved).toEqual([ADDRESS]);
  await expect.element(screen.getByText("Unencrypted", { exact: true })).toBeVisible();
  expect(screen.getByRole("button", { name: "Discard changes" }).query()).toBeNull();
});

it("shows the Hub's reason when it refuses to save the repository", async () => {
  const reason = "Only a confirmed device can perform this action on this Mac.";
  gitHub(reason);
  await using screen = await render(<MemoryCopies {...ref} />);
  await screen.getByRole("textbox", { name: "Repository address" }).fill(ADDRESS);
  await screen.getByRole("button", { name: "Save" }).click();
  await expect.element(screen.getByText(reason)).toBeVisible();
});

const storageHolds = (text: string) =>
  [localStorage, sessionStorage].some((storage) =>
    Object.keys(storage).some((key) => (storage.getItem(key) ?? "").includes(text)),
  );

it("sets up a relay copy only after the phrase is acknowledged, and keeps no copy of it", async () => {
  const calls = hub("off");
  await using screen = await render(<MemoryCopies {...ref} />);
  await screen.getByRole("button", { name: "Set up relay copy" }).click();
  await expect.element(screen.getByTestId("recovery-phrase")).toHaveTextContent(PHRASE);
  const enable = screen.getByRole("button", { name: "Enable encrypted copy" });
  await expect.element(enable).toBeDisabled();
  await screen.getByRole("checkbox").click();
  await enable.click();
  await expect.element(screen.getByTestId("recovery-phrase")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Up to date.", { exact: false })).toBeVisible();
  expect(calls.at(-1)).toEqual({
    threadId: ref.threadId,
    action: "confirm",
    pendingId: "setup-1",
    acknowledged: true,
  });
  expect(document.body.textContent).not.toContain(PHRASE);
  expect(storageHolds(PHRASE)).toBe(false);
  await screen.getByRole("button", { name: "Turn off" }).click();
  await expect.element(screen.getByRole("button", { name: "Remove relay copy…" })).toBeVisible();
});

it.each(["cancel", "unmount"])("releases a late restore preview after %s", async (exit) => {
  const calls = hub("off");
  const relay = respond.getMockImplementation()!;
  const reply = Promise.withResolvers<void>();
  respond.mockImplementation(async (registry, command, args) => {
    if (args.input.action === "unlock") await reply.promise;
    return relay(registry, command, args);
  });
  await using screen = await render(<MemoryCopies {...ref} />);
  const start = screen.getByRole("button", { name: "Restore copy" });
  await start.click();
  await screen.getByRole("textbox", { name: "Recovery phrase" }).fill(PHRASE);
  await screen.getByRole("button", { name: "Unlock copy" }).click();
  if (exit === "cancel") await screen.getByRole("button", { name: "Cancel" }).click();
  else await screen.unmount();
  reply.resolve();
  if (exit === "cancel") await expect.element(start).toBeEnabled();
  await expect
    .poll(() => calls.at(-1))
    .toEqual({
      threadId: ref.threadId,
      action: "cancel",
      pendingId: "restore-1",
    });
  expect(document.querySelector('[data-testid="restore-preview"]')).toBeNull();
  expect(calls.some((call) => call.action === "restore")).toBe(false);
});

it("lets a person unlock again after an expired preview", async () => {
  const calls = hub("off");
  const relay = respond.getMockImplementation()!;
  respond.mockImplementation(async (registry, command, args) =>
    args.input.action === "restore"
      ? { _tag: "Success", value: { state: "off", error: "This step expired. Start again." } }
      : relay(registry, command, args),
  );
  await using screen = await render(<MemoryCopies {...ref} />);
  await screen.getByRole("button", { name: "Restore copy" }).click();
  const field = screen.getByRole("textbox", { name: "Recovery phrase" });
  await field.fill(PHRASE);
  await screen.getByRole("button", { name: "Unlock copy" }).click();
  await screen.getByRole("button", { name: "Restore notes" }).click();
  await expect.element(screen.getByText("This step expired. Start again.")).toBeVisible();
  await expect.element(field).toHaveValue("");
  await expect.element(screen.getByRole("button", { name: "Unlock copy" })).toBeDisabled();
  respond.mockImplementation(relay);
  await field.fill(PHRASE);
  await screen.getByRole("button", { name: "Unlock copy" }).click();
  await screen.getByRole("button", { name: "Restore notes" }).click();
  await expect.element(screen.getByRole("button", { name: "Turn off" })).toBeVisible();
  expect(calls.filter((call) => call.action === "unlock")).toHaveLength(2);
});

it("restores through a preview and sends the phrase only as a redacted value", async () => {
  const calls = hub("off");
  await using screen = await render(<MemoryCopies {...ref} />);
  await screen.getByRole("button", { name: "Restore copy" }).click();
  const field = screen.getByRole("textbox", { name: "Recovery phrase" });
  await field.fill("wrong words");
  await screen.getByRole("button", { name: "Unlock copy" }).click();
  await expect
    .element(screen.getByText("This recovery phrase does not open the relay copy."))
    .toBeVisible();
  await field.fill(PHRASE + "  ");
  await screen.getByRole("button", { name: "Unlock copy" }).click();
  // The dialog is portalled outside the render container.
  const preview = () => document.querySelector('[data-testid="restore-preview"]')?.textContent;
  await expect.poll(preview).toContain("3 notes to restore");
  expect(preview()).toContain("2 notes that differ go to memory review");
  const unlock = calls.find((call) => call.action === "unlock" && call.phrase);
  expect(Redacted.isRedacted(unlock?.phrase)).toBe(true);
  expect(JSON.stringify(calls)).not.toContain(PHRASE);
  await screen.getByRole("button", { name: "Restore notes" }).click();
  await expect.poll(preview).toBeUndefined();
  expect(calls.at(-1)).toMatchObject({ action: "restore", pendingId: "restore-1" });
  expect(storageHolds(PHRASE)).toBe(false);
});

it("shows the relay copy as not offered, with no actions, when the relay does not offer it", async () => {
  hub("unavailable");
  await using screen = await render(<MemoryCopies {...ref} />);
  await expect
    .element(screen.getByRole("heading", { name: "Private Git repository" }))
    .toBeVisible();
  await expect.element(screen.getByRole("textbox", { name: "Repository address" })).toBeVisible();
  await expect.element(screen.getByText("Company relay")).toBeVisible();
  await expect.element(screen.getByText("Not offered here.", { exact: false })).toBeVisible();
  expect(screen.getByRole("button", { name: "Set up relay copy" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Restore copy" }).elements()).toHaveLength(0);
});

it("shows both destinations before an orchestrator is chosen, without asking the server", async () => {
  const calls = hub("off");
  respond.mockClear();
  await using screen = await render(<MemoryCopiesUnchosen />);
  await expect.element(screen.getByRole("heading", { name: "Memory copies" })).toBeVisible();
  await expect.element(screen.getByText("Company relay")).toBeVisible();
  await expect.element(screen.getByText("Private Git repository")).toBeVisible();
  await expect
    .element(screen.getByText("Choose an orchestrator above", { exact: false }))
    .toBeVisible();
  expect(screen.getByRole("button").elements()).toHaveLength(0);
  expect(respond).not.toHaveBeenCalled();
  expect(calls).toHaveLength(0);
});

const frame = (child: React.ReactNode) => (
  <div className="flex h-dvh overflow-hidden bg-background text-foreground">
    <aside className="w-56 shrink-0 border-r p-4">Settings</aside>
    <main className="min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both">
      <div className="mx-auto max-w-3xl p-4">{child}</div>
    </main>
  </div>
);

forEachViewport("Memory copy destinations", async (at) => {
  hub("active");
  await using screen = await render(frame(<MemoryCopies {...ref} />));
  const sync = screen.getByRole("button", { name: "Sync now" });
  await expect.element(sync).toBeVisible();
  const parts = {
    relay: screen.getByRole("heading", { name: "Company relay" }).element(),
    sync: sync.element(),
    off: screen.getByRole("button", { name: "Turn off" }).element(),
    git: screen.getByRole("heading", { name: "Private Git repository" }).element(),
    repository: screen.getByRole("textbox", { name: "Repository address" }).element(),
  };
  expectNoOverlap(parts);
  for (const [label, element] of Object.entries(parts)) expectUnclipped(element, label, "x");
  expectClickable(parts.sync, "Sync now");
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport("Recovery phrase setup", async (at) => {
  hub("off");
  await using screen = await render(frame(<MemoryCopies {...ref} />));
  await screen.getByRole("button", { name: "Set up relay copy" }).click();
  const phrase = screen.getByTestId("recovery-phrase");
  await expect.element(phrase).toBeVisible();
  const parts = {
    phrase: phrase.element(),
    saved: screen.getByRole("checkbox").element(),
    enable: screen.getByRole("button", { name: "Enable encrypted copy" }).element(),
  };
  expectNoOverlap(parts);
  for (const [label, element] of Object.entries(parts)) expectUnclipped(element, label);
  await at.screenshot();
});

forEachViewport("Restore preview", async (at) => {
  hub("off");
  await using screen = await render(frame(<MemoryCopies {...ref} />));
  await screen.getByRole("button", { name: "Restore copy" }).click();
  await screen.getByRole("textbox", { name: "Recovery phrase" }).fill(PHRASE);
  await screen.getByRole("button", { name: "Unlock copy" }).click();
  const preview = screen.getByTestId("restore-preview");
  await expect.element(preview).toBeVisible();
  const parts = {
    preview: preview.element(),
    restore: screen.getByRole("button", { name: "Restore notes" }).element(),
  };
  expectNoOverlap(parts);
  for (const [label, element] of Object.entries(parts)) expectUnclipped(element, label);
  expectClickable(parts.restore, "Restore notes");
  await at.screenshot();
});

forEachViewport(
  "Memory copies before a choice and when the relay does not offer copies",
  async (at) => {
    hub("unavailable");
    await using screen = await render(
      frame(
        <div className="grid gap-8">
          <MemoryCopiesUnchosen />
          <MemoryCopies {...ref} />
        </div>,
      ),
    );
    await expect.element(screen.getByText("Not offered here.", { exact: false })).toBeVisible();
    const headings = screen.getByRole("heading", { name: "Memory copies" }).elements();
    expect(headings).toHaveLength(2);
    for (const [index, heading] of headings.entries())
      expectUnclipped(heading, `heading ${index}`, "x");
    expectNoPageScroll();
    await at.screenshot();
  },
  [{ id: "1920x1080", width: 1920, height: 1080, deviceScaleFactor: 1 }],
);

function savedGitCopy() {
  hub("unavailable");
  const relay = respond.getMockImplementation()!;
  respond.mockImplementation(async (registry, command, args) => {
    if (command.tag === "memory.repoSetting")
      return {
        _tag: "Success",
        value: { url: ADDRESS, projects: false, enterprise: true, status: "" },
      };
    if (command.tag === "memory.gitCopyKey")
      return { _tag: "Success", value: { state: "on", status: "" } };
    if (command.tag === "memory.setRepo")
      return { _tag: "Success", value: "Git copy is disabled for this workspace." };
    return relay(registry, command, args);
  });
}

it("keeps saved Git copy actions away from an edited address until reverted", async () => {
  savedGitCopy();
  await using screen = await render(<MemoryCopies {...ref} />);
  const address = screen.getByRole("textbox", { name: "Repository address" });
  const change = screen.getByRole("button", { name: "Change phrase…" });
  await expect.element(change).toBeVisible();
  await address.fill("");
  await expect.element(screen.getByText(/Save to stop copying/)).toBeVisible();
  await address.fill("https://git.example/other.git");
  expect(change.query()).toBeNull();
  expect(screen.getByText("Encrypted", { exact: true }).query()).toBeNull();
  await screen.getByRole("button", { name: "Discard changes" }).click();
  await expect.element(address).toHaveValue(ADDRESS);
  await expect.element(change).toBeVisible();
});

it("shows a refused project notes change even when the address matches", async () => {
  savedGitCopy();
  await using screen = await render(<MemoryCopies {...ref} />);
  const toggle = screen.getByRole("switch", { name: "Include project notes" });
  await expect.element(screen.getByRole("button", { name: "Change phrase…" })).toBeVisible();
  await toggle.click();
  await screen.getByRole("button", { name: "Save" }).click();
  await expect.element(screen.getByText("Git copy is disabled for this workspace.")).toBeVisible();
  expect(respond.mock.calls.some(([, command]) => command.tag === "memory.sync")).toBe(false);
});
