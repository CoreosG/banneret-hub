import "../../index.css";
import type { SetupSyncInput, SetupSyncView } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SetupSyncPanel } from "./Panel";

type Action = SetupSyncInput["action"];
type Preview = NonNullable<SetupSyncView["preview"]>;
const paths = {
  codex: "/fixture/project/.agents/skills/review/SKILL.md",
  claudeCode: "/fixture/project/.claude/skills/review/SKILL.md",
};
const next = { path: paths.codex, text: "Check headings." };
const before = { path: paths.codex, text: "Check links." };
const change = {
  id: "skill:review",
  provider: "codex",
  before,
  after: next,
  approval: "automatic",
} as const;
const hook = {
  id: "hook:SessionStart",
  provider: "codex",
  approval: "hook",
  before: { path: "/fixture/project/.codex/hooks.json", text: null },
  after: { path: "/fixture/project/.codex/hooks.json", text: "echo 'Check format'" },
} as const;
const conflict = {
  id: "skill:review",
  versions: { claudeCode: [{ path: paths.claudeCode, text: "Check headings." }], codex: [before] },
};
const skip = {
  id: "hook:AfterEdit",
  provider: "codex",
  reason: "unsupported",
  source: "AfterEdit",
} as const;
const off: SetupSyncView = {
  enabled: false,
  supported: true,
  instructions: [],
  status: "synced",
  batchMinutes: 5,
  deadline: null,
  preview: null,
  skips: [],
  hooks: [],
  conflicts: [],
  outcomes: [],
  canUndo: false,
};
const on: SetupSyncView = { ...off, enabled: true };
const preview = (kind: Preview["kind"], changes: Preview["changes"] = [change]): Preview => ({
  kind,
  token: kind + "-preview",
  changes,
  deadline: kind === "automatic" ? 1_800_000_030_000 : null,
});

function harness(
  initial: SetupSyncView,
  replies: (action: Action) => SetupSyncView | "stale" = () => on,
) {
  const send = vi.fn(replies);
  const fix = vi.fn(async (): Promise<boolean | "unavailable"> => true);
  function Example() {
    const [view, setView] = useState(initial);
    return (
      <SetupSyncPanel
        view={view}
        project={null}
        machine="Fixture machine"
        disabled={false}
        send={async (action) => {
          const updated = send(action);
          if (updated !== "stale") setView(updated);
          return updated;
        }}
        fix={fix}
      />
    );
  }
  return { Example, send, fix };
}
const details = () => page.getByRole("button", { name: /Sync details ·/ }).click();

it("shows file and item changes before enabling, and can cancel the first preview", async () => {
  const { Example, send } = harness(off, (action) =>
    action.kind === "preview" ? { ...off, preview: preview("first") } : off,
  );
  await using screen = await render(<Example />);
  await screen.getByRole("switch", { name: "Sync global agent setup" }).click();
  const dialog = page.getByRole("dialog", { name: "Preview agent setup sync" });
  await expect.element(dialog.getByText(paths.codex)).toBeVisible();
  await expect.element(dialog.getByText("Check links.", { exact: false })).toBeVisible();
  await expect.element(dialog.getByText("Check headings.", { exact: false })).toBeVisible();
  await expect.element(dialog.getByText("Global setup · Fixture machine")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(send.mock.calls).toEqual([
    [{ kind: "preview" }],
    [{ kind: "cancel", token: "first-preview" }],
  ]);
  await expect
    .element(screen.getByRole("switch", { name: "Sync global agent setup" }))
    .not.toBeChecked();
});

it("cancels the automatic preview without sending apply", async () => {
  const { Example, send } = harness({ ...on, status: "syncing", preview: preview("automatic") });
  await using _screen = await render(<Example />);
  await details();
  await page.getByRole("button", { name: "Review changes" }).click();
  const dialog = page.getByRole("dialog", { name: "Preview agent setup changes" });
  await expect.element(dialog.getByText(/Applies after a 30-second preview/)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel sync" }).click();
  expect(send).toHaveBeenCalledExactlyOnceWith({ kind: "cancel", token: "automatic-preview" });
});

it("enables a first batch with only a command awaiting separate approval", async () => {
  const command = {
    ...hook,
    id: "prompt:review",
    after: { path: "/fixture/.codex/prompts/review.md", text: "Review links." },
  };
  const { Example, send } = harness(off, (action) => {
    if (action.kind === "preview")
      return { ...off, hooks: [command], preview: preview("first", []) };
    if (action.kind === "apply")
      return { ...on, hooks: [command], preview: preview("confirm", []) };
    return on;
  });
  await using screen = await render(<Example />);
  await screen.getByRole("switch", { name: "Sync global agent setup" }).click();
  await page.getByRole("button", { name: "Enable and apply" }).click();
  await page.getByRole("button", { name: "Review command" }).click();
  const approval = page.getByRole("dialog", { name: "Approve synced command?" });
  await expect.element(approval.getByText(command.after.path)).toBeVisible();
  await approval.getByRole("button", { name: "Approve command" }).click();
  expect(send.mock.calls).toEqual([
    [{ kind: "preview" }],
    [{ kind: "apply", token: "first-preview" }],
    [{ kind: "approveHook", token: "confirm-preview", id: command.id, provider: command.provider }],
  ]);
});

it("preselects keeping conflicting versions separate", async () => {
  const { Example, send } = harness({ ...on, status: "attention", conflicts: [conflict] });
  await using _screen = await render(<Example />);
  await details();
  await page.getByRole("button", { name: "Compare" }).click();
  const dialog = page.getByRole("dialog", { name: "Choose which version to use" });
  await expect
    .element(dialog.getByRole("radio", { name: "Keep both versions separate" }))
    .toBeChecked();
  await dialog.getByRole("button", { name: "Continue" }).click();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    kind: "resolve",
    id: "skill:review",
    choice: "separate",
  });
});

it("asks again before applying the chosen conflict version", async () => {
  const { Example, send } = harness(
    { ...on, status: "attention", conflicts: [conflict] },
    (action) => (action.kind === "resolve" ? { ...on, preview: preview("resolution") } : on),
  );
  await using _screen = await render(<Example />);
  await details();
  await page.getByRole("button", { name: "Compare" }).click();
  await page.getByRole("radio", { name: /Claude Code/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  const dialog = page.getByRole("dialog", { name: "Preview the chosen version" });
  await expect.element(dialog.getByText(paths.codex)).toBeVisible();
  expect(send).toHaveBeenCalledTimes(1);
  await dialog.getByRole("button", { name: "Apply change" }).click();
  expect(send).toHaveBeenLastCalledWith({ kind: "apply", token: "resolution-preview" });
});

it("requires a separate hook approval and shows the destination command", async () => {
  const { Example, send } = harness({
    ...on,
    status: "attention",
    hooks: [hook],
    preview: preview("confirm", []),
  });
  await using _screen = await render(<Example />);
  await details();
  await page.getByRole("button", { name: "Review hook" }).click();
  const dialog = page.getByRole("dialog", { name: "Approve synced hook?" });
  await expect.element(dialog.getByText(/echo 'Check format'/)).toBeVisible();
  expect(send).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Approve hook" }).click();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    kind: "approveHook",
    token: "confirm-preview",
    id: "hook:SessionStart",
    provider: hook.provider,
  });
});

it("shows Cursor support and reviews its hook separately from Codex", async () => {
  const cursorHook = {
    ...hook,
    provider: "cursor",
    before: { path: "/fixture/project/.cursor/hooks.json", text: null },
    after: { path: "/fixture/project/.cursor/hooks.json", text: "echo 'Check Cursor format'" },
  } as const;
  const { Example, send } = harness({
    ...on,
    status: "attention",
    hooks: [hook, cursorHook],
    preview: preview("confirm", []),
  });
  await using screen = await render(<Example />);
  await expect.element(screen.getByText("Supported", { exact: true })).toBeVisible();
  await expect
    .element(
      screen.getByText(
        "Portable text skills, plain commands, portable MCP entries, and a limited sessionStart hook",
      ),
    )
    .toBeVisible();
  await details();
  await page.getByRole("button", { name: "Review hook" }).last().click();
  const dialog = page.getByRole("dialog", { name: "Approve synced hook?" });
  await expect.element(dialog.getByText(/echo 'Check Cursor format'/)).toBeVisible();
  await expect.element(dialog.getByText(hook.after.path)).not.toBeInTheDocument();
  await dialog.getByRole("button", { name: "Approve hook" }).click();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    kind: "approveHook",
    token: "confirm-preview",
    id: cursorHook.id,
    provider: "cursor",
  });
});

it("previews undo and opens an agent draft without applying a skipped item", async () => {
  const { Example, send, fix } = harness({ ...on, canUndo: true, skips: [skip] }, (action) =>
    action.kind === "undo"
      ? { ...on, canUndo: true, skips: [skip], preview: preview("undo") }
      : { ...on, skips: [skip] },
  );
  await using _screen = await render(<Example />);
  await details();
  await page.getByRole("button", { name: "Undo last sync" }).click();
  const dialog = page.getByRole("dialog", { name: "Undo last sync?" });
  await expect.element(dialog.getByText(/Backups stay on this machine for 30 days/)).toBeVisible();
  expect(send).toHaveBeenCalledExactlyOnceWith({ kind: "undo" });
  await dialog.getByRole("button", { name: "Undo sync", exact: true }).click();
  await page.getByRole("button", { name: "Fix with agent" }).click();
  expect(fix).toHaveBeenCalledExactlyOnceWith(skip);
  expect(send).toHaveBeenCalledTimes(2);
});

it("explains an unavailable draft provider and clears that advice after a retry", async () => {
  const { Example, fix, send } = harness({ ...on, skips: [{ ...skip, provider: "example" }] });
  fix.mockResolvedValueOnce("unavailable").mockRejectedValueOnce(new Error("offline"));
  await using screen = await render(<Example />);
  await details();
  const button = screen.getByRole("button", { name: "Fix with Codex" });
  await button.click();
  await expect.element(screen.getByText(/Codex.*Fixture machine/)).toBeVisible();
  await button.click();
  await expect.element(screen.getByText(/Could not open the draft/)).toBeVisible();
  await button.click();
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
});

it("previews a pasted skill proposal before enabling its apply button", async () => {
  const followup = { ...skip, id: "skill:review" };
  const { Example, send } = harness({ ...on, status: "attention", skips: [followup] }, (action) =>
    action.kind === "proposal" ? { ...on, preview: preview("proposal") } : on,
  );
  await using _screen = await render(<Example />);
  await details();
  await page.getByRole("button", { name: "Adapter or paste" }).click();
  const proposal = '{"text":"Check headings."}';
  await page.getByRole("textbox", { name: "Agent proposal" }).fill(proposal);
  await page.getByRole("button", { name: "Review proposal" }).click();
  const dialog = page.getByRole("dialog", { name: "Review setup proposal" });
  await expect.element(dialog.getByText(paths.codex)).toBeVisible();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    kind: "proposal",
    id: followup.id,
    provider: "codex",
    proposal,
  });
  await dialog.getByRole("button", { name: "Apply proposal" }).click();
  expect(send).toHaveBeenLastCalledWith({ kind: "apply", token: "proposal-preview" });
});

it("opens a local adapter change for review without applying it", async () => {
  const skill = { ...skip, id: "skill:review" };
  const { Example, send } = harness({ ...on, status: "attention", skips: [skill] }, () => ({
    ...on,
    status: "attention",
    skips: [skill, { ...skill, provider: "cursor", detail: "Cursor still needs translation." }],
    preview: preview("proposal"),
  }));
  await using screen = await render(<Example />);
  await details();
  await screen.getByRole("button", { name: "Adapter or paste" }).click();
  await screen.getByRole("button", { name: "Try local adapter" }).click();
  await expect.element(screen.getByRole("button", { name: "Apply proposal" })).toBeVisible();
  await expect.element(screen.getByText(/no supported mapping/)).not.toBeInTheDocument();
  await expect.element(screen.getByText(/Cursor still needs translation/)).toBeVisible();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    kind: "localAdapter",
    id: skill.id,
    provider: skill.provider,
  });
});

it("keeps a local adapter refusal visible instead of opening an earlier proposal", async () => {
  const previous = { ...on, preview: preview("proposal"), skips: [skip] };
  const reason = "No local adapter is registered for this provider.";
  const { Example } = harness(previous, () => ({
    ...previous,
    skips: [{ ...skip, detail: reason }],
  }));
  await using screen = await render(<Example />);
  await details();
  await screen.getByRole("button", { name: "Adapter or paste" }).click();
  await screen.getByRole("button", { name: "Try local adapter" }).click();
  await expect.element(screen.getByText(reason)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Apply proposal" }))
    .not.toBeInTheDocument();
});

it("shows a secret refusal without offering to send the item to an agent", async () => {
  const { Example } = harness({
    ...on,
    skips: [{ id: "prompt:review", provider: "codex", reason: "secret" }],
  });
  await using _screen = await render(<Example />);
  await details();
  await expect
    .element(page.getByText("Contains something that looks like a secret — not synced"))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Fix with agent" }))
    .not.toBeInTheDocument();
});

it("requests an instruction scan only when the person refreshes from the panel", async () => {
  const { Example, send } = harness(off, () => off);
  await using screen = await render(<Example />);
  expect(send).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Refresh instructions" }).click();
  expect(send).toHaveBeenCalledExactlyOnceWith({ kind: "status", includeInstructions: true });
});

it("keeps stale sync details hidden until a failed read recovers", async () => {
  const retry = vi.fn();
  const panel = (readState?: "loading" | "failed") => (
    <SetupSyncPanel
      view={on}
      project={null}
      machine="Desk"
      initialDetails
      disabled={!!readState}
      readState={readState}
      onRetry={retry}
      send={vi.fn()}
      fix={vi.fn()}
    />
  );
  await using screen = await render(panel("loading"));
  await expect.element(screen.getByText("Checking setup sync…")).toBeVisible();
  await screen.rerender(panel("failed"));
  expect(page.getByRole("dialog").query()).toBeNull();
  expect(screen.getByText("Reference-only machine").query()).toBeNull();
  expect(screen.getByRole("button", { name: /Sync details ·/ }).query()).toBeNull();
  await screen.getByRole("button", { name: "Try again" }).click();
  expect(retry).toHaveBeenCalledTimes(1);
  await screen.rerender(panel());
  await expect.element(page.getByRole("dialog", { name: "Sync details" })).toBeVisible();
  await screen.rerender(panel("failed"));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});

it("reloads stale proposals without starting sync or applying a replacement", async () => {
  const { Example, send } = harness({ ...on, preview: preview("proposal") }, (action) =>
    action.kind === "status" ? on : "stale",
  );
  await using screen = await render(<Example />);
  await details();
  await screen.getByRole("button", { name: "Review changes" }).click();
  await screen.getByRole("button", { name: "Apply proposal" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Setup changed. Choose Sync now to check the latest files.");
  await expect.element(screen.getByRole("button", { name: "Sync now" })).toBeVisible();
  expect(send.mock.calls).toEqual([
    [{ kind: "apply", token: "proposal-preview" }],
    [{ kind: "status" }],
  ]);
});

it("keeps pasted text available to copy when setup changes", async () => {
  const { Example } = harness({ ...on, skips: [{ ...skip, id: "skill:review" }] }, (action) =>
    action.kind === "status" ? on : "stale",
  );
  await using screen = await render(<Example />);
  await details();
  await screen.getByRole("button", { name: "Adapter or paste" }).click();
  const field = screen.getByRole("textbox", { name: "Agent proposal" });
  const draft = '{"text":"Review locally."}';
  await field.fill(draft);
  await screen.getByRole("button", { name: "Review proposal" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "Setup changed. Copy your proposal before choosing Cancel to review the latest files.",
    );
  await expect.element(field).toHaveValue(draft);
});
