import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2TurnItem,
  type ProviderSwitchSide,
  type ServerProvider,
  type SwitchNotice,
} from "@t3tools/contracts";
import { useImperativeHandle } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import type { ChatComposerProps } from "../components/chat/ChatComposer";
import { ComposerBanner } from "../components/chat/ComposerBanner";
import { ComposerBannerStack } from "../components/chat/ComposerBannerStack";
import { V2LifecycleRow } from "../components/chat/V2LifecycleRow";
import { useComposerDraftStore } from "../composerDraftStore";
import { relayKey } from "./enrolmentStore";
import { ChatComposer } from "./MemoryComposer";
import { useOrchestrators } from "./orchestratorStore";
import { useSwitchBanner } from "./ProviderSwitchNotice";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectInside, expectNoPageScroll, forEachViewport, windowRect } from "./test/viewports";

const ask = vi.hoisted(() => vi.fn());
const insert = vi.hoisted(() => vi.fn());
const send = vi.hoisted(() => vi.fn());
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
// The upstream composer, down to what the Hub's wrapper hands it: the banners, the draft and Send.
vi.mock("../components/chat/ChatComposer", async () => {
  const { ComposerBannerStack } = await import("../components/chat/ComposerBannerStack");
  const { useComposerDraftStore } = await import("../composerDraftStore");
  return {
    ChatComposer: (props: ChatComposerProps) => {
      const prompt = useComposerDraftStore(
        (store) => store.getComposerDraft(props.composerDraftTarget)?.prompt ?? "",
      );
      useImperativeHandle(
        props.composerRef,
        () =>
          ({
            insertTextAtEnd: (text: string, options: unknown) => {
              const accepted = insert(text, options) !== false;
              const drafts = useComposerDraftStore.getState();
              const before = drafts.getComposerDraft(props.composerDraftTarget)?.prompt ?? "";
              if (accepted)
                drafts.setPrompt(props.composerDraftTarget, `${before}\n${text}`.trimStart());
              return accepted;
            },
          }) as never,
      );
      return (
        <div className="min-w-0">
          <ComposerBannerStack items={props.bannerItems} />
          <p aria-label="Message" className="rounded-2xl border bg-card p-4 whitespace-pre-wrap">
            {prompt}
          </p>
          <button type="button" onClick={() => props.onSend()}>
            Send
          </button>
        </div>
      );
    },
  };
});
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  const Atom = await import("effect/reactivity/Atom");
  const allowed = Atom.make(true);
  return {
    ...original,
    createEnvironmentRpcCommand: (
      ...args: Parameters<typeof original.createEnvironmentRpcCommand>
    ) =>
      args[1].tag === "memory.switchNotice" || args[1].tag === "memory.switchDraft"
        ? { tag: args[1].tag, permissionAtom: () => allowed }
        : original.createEnvironmentRpcCommand(...args),
    runAtomCommand: ask,
  };
});
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const Atom = await import("effect/reactivity/Atom");
  const providers = Atom.make(
    [
      ["claudeAgent", "claudeAgent", "Claude"],
      ["claude_work", "claudeAgent", "Claude work"],
      ["codex", "codex", "Codex"],
      ["kiro", "kiro", "Kiro"],
    ].map(
      ([instanceId, driver, displayName]) =>
        ({
          instanceId,
          driver,
          displayName,
          enabled: true,
          installed: true,
          models: [],
        }) as unknown as ServerProvider,
    ),
  );
  // A second account is an instance in the settings; only the default ones exist without that.
  const settings = Atom.make({
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      [ProviderInstanceId.make("claude_work")]: {
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
      },
    },
  });
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: () => providers,
      settingsValueAtom: () => settings,
    },
  };
});

// The server test asserts that the real profiles give these.
const sides: Record<string, ProviderSwitchSide> = {
  claudeAgent: {
    name: "Claude Code",
    integrated: true,
    project:
      "CLAUDE.md, .claude/CLAUDE.md and CLAUDE.local.md. AGENTS.md and .claude/AGENTS.md only when none of these is found",
    personal: "~/.claude/CLAUDE.md",
  },
  codex: {
    name: "Codex",
    integrated: true,
    project: "AGENTS.override.md or AGENTS.md",
    personal: "~/.codex/AGENTS.override.md or ~/.codex/AGENTS.md",
  },
  kiro: { name: "Kiro", integrated: false, project: null, personal: null },
};

/** Answers the notice read until the test ends. */
function answering() {
  ask.mockImplementation(async (_registry, _command, { input }) => ({
    _tag: "Success",
    value: {
      from: sides[input.from]!,
      to: sides[input.to]!,
      notes: 38,
      carried: input.handoffId ? { items: 14, of: 61 } : null,
    } satisfies SwitchNotice,
  }));
  return { [Symbol.dispose]: () => void ask.mockReset() };
}

const environmentId = EnvironmentId.make("machine");
const selection = (instanceId: string) => ({ instanceId, model: "model" }) as ModelSelection;
const runsOf = (instances: ReadonlyArray<string>) =>
  instances.map((instanceId, index) => ({
    id: `run-${index + 1}`,
    ordinal: index + 1,
    status: "completed",
    startedAt: {},
    providerInstanceId: instanceId,
    modelSelection: selection(instanceId),
  })) as unknown as ChatComposerProps["activeThreadRuns"];

function handoff(
  thread: string,
  from: string,
  to: string,
  options: { title?: string; resumed?: boolean } = {},
) {
  return {
    type: "handoff",
    threadId: ThreadId.make(thread),
    runId: "run-2",
    title: options.title ?? "Provider handoff",
    status: "completed",
    strategy: options.resumed ? "delta_since_target_last_seen" : "full_thread_summary",
    contextHandoffId: "handoff-1",
    fromProviderInstanceIds: [from],
    toProviderInstanceId: to,
  } as unknown as OrchestrationV2TurnItem;
}

const row = (thread: string, from: string, to: string, options?: Parameters<typeof handoff>[3]) => (
  <V2LifecycleRow
    environmentId={environmentId}
    item={handoff(thread, from, to, options)}
    runs={runsOf([from, to])}
    onOpenThread={() => {}}
  />
);

function ComposerLine({ thread, from }: { thread: string; from: string }) {
  const { banner } = useSwitchBanner({
    environmentId,
    activeThreadId: ThreadId.make(thread),
    composerDraftTarget: { environmentId, threadId: ThreadId.make(thread) },
    activeThread: {
      modelSelection: selection(from),
      latestRun: {},
      itemCount: 1,
      runtime: null,
    },
    activeThreadRuns: runsOf([from]),
    providerStatuses: [
      { instanceId: "claudeAgent", driver: "claudeAgent" },
      { instanceId: "claude_work", driver: "claudeAgent" },
      { instanceId: "codex", driver: ProviderDriverKind.make("codex") },
      { instanceId: "kiro", driver: "kiro" },
    ],
    multipleModelSelections: null,
  } as unknown as ChatComposerProps);
  return (
    <ComposerBanner.Column>
      <ComposerBannerStack items={banner ? [banner] : []} />
      <ComposerBanner.Attachment>
        <div data-testid={`composer-${thread}`} className="h-24 rounded-2xl border bg-card" />
      </ComposerBanner.Attachment>
    </ComposerBanner.Column>
  );
}

function pick(thread: string, instanceId: string) {
  useComposerDraftStore
    .getState()
    .setModelSelection({ environmentId, threadId: ThreadId.make(thread) }, selection(instanceId), {
      explicit: true,
    });
}

/** A pick is saved with the thread's draft: one test's picks are gone after it. */
function ownDrafts(): Disposable {
  const stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => useComposerDraftStore.setState(drafts, true));
  return stack;
}

const card = () => page.getByRole("region", { name: "Provider switch" });
const expectCard = (text: string) =>
  expect.poll(() => card().query()?.textContent ?? "").toContain(text);

it("shows what applies after a switch from Claude to Codex", async () => {
  using _answers = answering();
  await using _screen = await render(row("to-codex", "claudeAgent", "codex"));
  await expectCard("Now on Codex.New session.");
  await expectCard("14 of 61 history items.");
  await expectCard("38 Banneret notes available.");
  await expectCard("Codex's own instructions.Project: AGENTS.override.md or AGENTS.md.");
  await expectCard("Claude Code's own instructions.Project: CLAUDE.md, .claude/CLAUDE.md");
  await expect.element(page.getByText("Context handoff")).toBeVisible();
});

it("says a switch back to Claude resumes its earlier session", async () => {
  using _answers = answering();
  await using _screen = await render(row("to-claude", "codex", "claudeAgent", { resumed: true }));
  await expectCard("Now on Claude Code.Resumed its earlier session.");
  await expectCard("14 of 61 history items since it last ran.");
});

it("says a provider with no profile isn't fully integrated and names no files for it", async () => {
  using _answers = answering();
  await using _screen = await render(row("to-kiro", "codex", "kiro"));
  await expectCard(
    "Now appliesKiro isn't fully integrated: the Hub does not know which files it reads.Instead of",
  );
});

it.each([
  ["a second account of one provider", row("account", "claudeAgent", "claude_work")],
  ["the same provider", row("same", "codex", "codex", { title: "Recovered context" })],
  ["a fork", row("fork", "claudeAgent", "codex", { title: "Fork context" })],
])("adds no notice for %s", async (_name, element) => {
  using _answers = answering();
  await using _screen = await render(element);
  await expect.element(page.getByText(/handoff/i)).toBeVisible();
  expect(card().query()).toBeNull();
  expect(ask).not.toHaveBeenCalled();
});

describe("composer line", () => {
  it.each([
    ["claudeAgent", "codex", "Switching to Codex starts a new session."],
    ["codex", "claudeAgent", "Switching to Claude Code starts a new session."],
  ])("announces a pick from %s to %s", async (from, to, title) => {
    const thread = `compose-${from}-${to}`;
    using _drafts = ownDrafts();
    using _answers = answering();
    await using _screen = await render(<ComposerLine thread={thread} from={from} />);
    expect(page.getByText(/Switching to/).query()).toBeNull();
    pick(thread, to);
    await expect.element(page.getByText(title)).toBeVisible();
    await expect
      .element(page.getByText(`${sides[to]!.name} follows its own instruction files.`))
      .toBeVisible();
    pick(thread, from);
    await expect.poll(() => page.getByText(/Switching to/).query()).toBeNull();
  });

  it("says so when the picked provider has no profile", async () => {
    using _drafts = ownDrafts();
    using _answers = answering();
    await using _screen = await render(<ComposerLine thread="compose-kiro" from="codex" />);
    pick("compose-kiro", "kiro");
    await expect.element(page.getByText("Switching to Kiro starts a new session.")).toBeVisible();
    await expect.element(page.getByText(/Kiro isn't fully integrated/)).toBeVisible();
  });

  it("stays away for another account of the same provider", async () => {
    using _drafts = ownDrafts();
    using _answers = answering();
    await using _screen = await render(
      <ComposerLine thread="compose-account" from="claudeAgent" />,
    );
    pick("compose-account", "claude_work");
    await expect.element(page.getByTestId("composer-compose-account")).toBeVisible();
    expect(page.getByText(/Switching to/).query()).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });
});

forEachViewport("the provider switch notice stays inside the chat column", async (at) => {
  using _drafts = ownDrafts();
  using _answers = answering();
  const thread = `layout-${at.id}`;
  await using _screen = await render(
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      <div className="min-h-0 flex-1 overflow-y-auto px-4">
        <div className="chat-content-lane pt-6" data-testid="lane">
          <p className="ml-auto w-fit rounded-2xl bg-secondary px-4 py-2 text-sm">
            Claude is close to its limit. Carry on with the retry change on Codex.
          </p>
          {row(thread, "claudeAgent", "codex")}
          <p className="text-sm">I read the earlier work. I will finish the retry change.</p>
        </div>
      </div>
      <div className="px-4 pb-4">
        <div className="chat-content-lane">
          <ComposerLine thread={thread} from="codex" />
        </div>
      </div>
    </div>,
  );
  pick(thread, "claudeAgent");
  await expect.element(card()).toBeVisible();
  const line = page.getByText("Switching to Claude Code starts a new session.");
  await expect.element(line).toBeVisible();
  await expect
    .element(page.getByText("Claude Code follows its own instruction files."))
    .toBeVisible();

  const lane = page.getByTestId("lane").element().getBoundingClientRect();
  const notice = card().element() as HTMLElement;
  expectInside(notice, windowRect(), "the switch notice");
  expectInside(line.element(), windowRect(), "the composer line");
  const box = notice.getBoundingClientRect();
  expect(box.left).toBeGreaterThanOrEqual(lane.left - 0.5);
  expect(box.right).toBeLessThanOrEqual(lane.right + 0.5);
  for (const part of [notice, ...notice.querySelectorAll<HTMLElement>("dt, dd, p")]) {
    expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth + 1);
  }
  // A cut banner offers its full text behind a button.
  await expect.poll(() => page.getByRole("button", { name: /^Show/ }).query()).toBeNull();
  expectNoPageScroll();
  await at.screenshot();
});

// The optional preparation, through the Hub's own composer wrapper.
function account(
  instanceId: string,
  driver: string,
  displayName: string,
  models: ReadonlyArray<readonly [string, string]>,
  usedPercent = 40,
) {
  return {
    instanceId,
    driver,
    displayName,
    enabled: true,
    installed: true,
    status: "ready",
    version: null,
    checkedAt: "2026-12-14T00:00:00Z",
    auth: { status: "authenticated", label: "Max plan", email: `${instanceId}@example.com` },
    models: models.map(([slug, name]) => ({ slug, name, isCustom: false, capabilities: null })),
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-12-14T00:00:00Z",
      windows: [{ id: "primary", kind: "session", label: "5-hour", usedPercent }],
    },
  } as unknown as ServerProvider;
}

const opus = ["claude-opus", "Opus"] as const;
const claude = (used?: number) => account("claudeAgent", "claudeAgent", "Claude", [opus], used);
const claudeWork = account("claude_work", "claudeAgent", "Claude work", [opus], 10);
const codex = account("codex", "codex", "Codex", [
  ["gpt-main", "GPT"],
  ["gpt-small", "GPT small"],
]);

const source = { revision: "rev-1", scope: "The whole of this chat.", count: 12 };
const summary = {
  ...source,
  status: "generated",
  revision: "rev-2",
  text: "We agreed to retry twice.",
};

interface Draft {
  readonly action: "preview" | "generate" | "validate";
  readonly [key: string]: unknown;
}
type Answer = object | Promise<object>;

/** Answers both reads until the test ends. `drafts` records what was asked, with its signal. */
function server(
  options: {
    continuity?: boolean;
    on?: Partial<Record<Draft["action"], (input: Draft) => Answer>>;
  } = {},
) {
  const drafts: Array<{ input: Draft; signal: AbortSignal | undefined }> = [];
  const stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  const composer = useComposerDraftStore.getState();
  const roles = useOrchestrators.getState();
  stack.defer(() => {
    useComposerDraftStore.setState(composer, true);
    useOrchestrators.setState(roles, true);
    ask.mockReset();
    insert.mockReset();
    send.mockReset();
  });
  const side = { integrated: true, project: null, personal: null };
  ask.mockImplementation((_registry, command, { input }, run) => {
    if (command.tag === "memory.switchNotice")
      return Promise.resolve({
        _tag: "Success",
        value: {
          from: { ...side, name: input.from },
          to: { ...side, name: input.to === "codex" ? "Codex" : "Claude Code" },
          notes: null,
          carried: null,
          ...(options.continuity === false ? {} : { continuity: true }),
        },
      });
    if (command.tag !== "memory.switchDraft") return new Promise(() => {});
    drafts.push({ input, signal: run?.signal });
    const action = (input as Draft).action;
    const fallback = {
      preview: { ...source, status: "ready" },
      generate: summary,
      validate: { ...source, status: "ready", revision: "rev-2" },
    }[action];
    return Promise.resolve(options.on?.[action]?.(input) ?? fallback).then((value) => ({
      _tag: "Success",
      value,
    }));
  });
  return {
    drafts,
    actions: () => drafts.map((draft) => draft.input.action),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

let chats = 0;
/** A chat with a previous run and a model picker for the next message. */
function orchestratorChat(
  providers: ReadonlyArray<ServerProvider> = [claude(), claudeWork, codex],
  previous: "claudeAgent" | "codex" = "claudeAgent",
) {
  const threadId = ThreadId.make(`chat-${(chats += 1)}`);
  const ref = { environmentId, threadId };
  const selection = (instanceId: string, model: string) =>
    ({ instanceId, model }) as ModelSelection;
  const last = selection(previous, previous === "codex" ? "gpt-main" : "claude-opus");
  const pick = (model: string, instanceId = "codex") =>
    useComposerDraftStore
      .getState()
      .setModelSelection(ref, selection(instanceId, model), { explicit: true });
  const composerRef = { current: null };
  const element = () => {
    const props = {
      environmentId,
      routeThreadRef: ref,
      activeThreadId: threadId,
      composerDraftTarget: ref,
      composerRef,
      promptRef: { current: "" },
      activeThread: { modelSelection: last, latestRun: {}, itemCount: 1, runtime: null },
      activeThreadRuns: [
        {
          id: "run-1",
          status: "completed",
          startedAt: {},
          providerInstanceId: last.instanceId,
          modelSelection: last,
        },
      ],
      providerStatuses: providers,
      multipleModelSelections: null,
      bannerItems: [],
      onSend: send,
    } as unknown as ChatComposerProps;
    return (
      <div className="flex h-screen flex-col justify-end overflow-hidden bg-background text-foreground">
        <div className="chat-content-lane px-4 pb-4">
          <ChatComposer
            {...props}
            providerNotice={{ selectedProviderEntry: undefined, providerInstanceEntries: [] }}
          />
        </div>
      </div>
    );
  };
  return { ref, threadId, pick, element };
}

const prepare = () => page.getByRole("button", { name: "Prepare summary…" });
const dialog = () => page.getByRole("dialog", { name: "Prepare a summary" });
const button = (name: string) => page.getByRole("button", { name, exact: true });
const radio = (name: RegExp) => page.getByRole("radio", { name });
const message = () => page.getByLabelText("Message").element().textContent;
const earlier = () => page.getByRole("checkbox", { name: /^Include earlier history/ });
const expectText = (text: string) =>
  expect.poll(() => dialog().query()?.textContent ?? "").toContain(text);

async function open(thread: ReturnType<typeof orchestratorChat>) {
  thread.pick("gpt-main");
  await prepare().click();
  await expect.element(dialog()).toBeVisible();
}

describe("choosing the model", () => {
  it("previews on open and asks nothing more while the choice changes", async () => {
    using api = server();
    const thread = orchestratorChat();
    await using screen = await render(thread.element());
    thread.pick("gpt-main");
    await expect.element(prepare()).toBeVisible();
    expect(api.drafts).toEqual([]);
    await open(thread);
    await expectText("Switching to GPT on Codex.");
    await expectText("12 messages · What’s included");
    await expect.element(earlier()).not.toBeChecked();
    await expectText("Generate sends that history to Opus on Claude");
    await expectText("Max plan · 5-hour 40% used");
    await expect.element(radio(/^Current model/)).toBeChecked();
    await radio(/^Target model/).click();
    await expectText("Generate sends that history to GPT on Codex");
    expect(api.drafts.map((draft) => draft.input)).toEqual([
      {
        threadId: thread.threadId,
        fromInstanceId: "claudeAgent",
        toInstanceId: "codex",
        toModel: "gpt-main",
        action: "preview",
        includeEarlier: false,
      },
    ]);
    expect(screen.router).toBeDefined();
  });

  it.each([
    ["the current model", undefined, "claudeAgent", "claude-opus"],
    ["the target model", /^Target model/, "codex", "gpt-main"],
  ])("generates with %s, exactly and with consent", async (_name, choice, instanceId, model) => {
    using api = server();
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    if (choice) await radio(choice).click();
    await button("Generate summary").click();
    await expect.element(button("Add to message")).toBeVisible();
    expect(api.drafts.at(-1)!.input).toMatchObject({
      action: "generate",
      revision: "rev-1",
      consent: true,
      instanceId,
      model,
    });
  });

  it("tells two accounts of one model apart", async () => {
    using api = server();
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    await radio(/^Choose another/).click();
    await expect.element(button("Generate summary")).toBeDisabled();
    await page.getByRole("combobox", { name: "Another model" }).click();
    await expect.element(page.getByRole("option", { name: "GPT small · Codex" })).toBeVisible();
    expect(page.getByRole("option", { name: "Opus · Claude", exact: true }).query()).toBeNull();
    await page.getByRole("option", { name: "Opus · Claude work" }).click();
    await expectText("Generate sends that history to Opus on Claude work");
    await expectText("5-hour 10% used");
    expect(api.actions()).toEqual(["preview"]);
    await button("Generate summary").click();
    await expect.element(button("Add to message")).toBeVisible();
    expect(api.drafts.at(-1)!.input).toMatchObject({
      instanceId: "claude_work",
      model: "claude-opus",
    });
  });

  it("numbers two accounts that share a name and generates with the one chosen", async () => {
    using api = server();
    // A name the person gave to both; unnamed instances already differ by their instance.
    const thread = orchestratorChat([
      account("claudeAgent", "claudeAgent", "Team", [opus]),
      account("claude_work", "claudeAgent", "Team", [opus], 10),
      codex,
    ]);
    await using _screen = await render(thread.element());
    await open(thread);
    await expectText("Current modelOpus · Team (account ");
    const current = /Team \(account (\d)\)/.exec(dialog().element().textContent!)![1];
    const other = current === "1" ? "2" : "1";
    await radio(/^Choose another/).click();
    await page.getByRole("combobox", { name: "Another model" }).click();
    await page.getByRole("option", { name: `Opus · Team (account ${other})` }).click();
    await expectText(`Generate sends that history to Opus on Team (account ${other})`);
    expect(dialog().element().textContent).not.toContain("@example.com");
    await button("Generate summary").click();
    await expect.element(button("Add to message")).toBeVisible();
    expect(api.drafts.at(-1)!.input).toMatchObject({ instanceId: "claude_work" });
  });

  it("offers the others at once when the current model is used up, and picks none", async () => {
    using api = server();
    const thread = orchestratorChat([claude(100), claudeWork, codex]);
    await using _screen = await render(thread.element());
    await open(thread);
    await expectText("Opus on Claude has no usage left. Choose another model.");
    await expect.element(radio(/^Current model/)).toHaveAttribute("aria-disabled", "true");
    await expect.element(button("Generate summary")).toBeDisabled();
    await radio(/^Target model/).click();
    await expect.element(button("Generate summary")).toBeEnabled();
    expect(api.actions()).toEqual(["preview"]);
  });

  it("waits for a click after a failed generation, and tries nothing else", async () => {
    using api = server({
      on: { generate: () => ({ ...source, status: "failed", scope: "private provider failure" }) },
    });
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    await button("Generate summary").click();
    await expectText("Opus on Claude did not write a summary. Nothing else was tried.");
    expect(dialog().element().textContent).not.toContain("private provider failure");
    expect(api.actions()).toEqual(["preview", "generate"]);
    await button("Try again").click();
    await expect.poll(api.actions).toEqual(["preview", "generate", "generate"]);
    expect(api.drafts[2]!.input).toMatchObject({ instanceId: "claudeAgent" });
  });
});

describe("review and add", () => {
  it("starts over from a fresh preview, never from the old result", async () => {
    using api = server();
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    await button("Generate summary").click();
    await button("Start over").click();
    await expectText("12 messages · What’s included");
    await button("Generate summary").click();
    await expect.element(button("Add to message")).toBeVisible();
    expect(api.actions()).toEqual(["preview", "generate", "preview", "generate"]);
    // The first result carried "rev-2"; the second run is bound to the preview again.
    expect(api.drafts[3]!.input).toMatchObject({ revision: "rev-1" });
  });

  it("adds the edited summary after the draft once it checks out, and sends nothing", async () => {
    using api = server();
    const thread = orchestratorChat();
    useComposerDraftStore.getState().setPrompt(thread.ref, "My half-written question");
    await using _screen = await render(thread.element());
    await open(thread);
    await button("Generate summary").click();
    const text = page.getByRole("textbox", { name: "Summary" });
    await expect.element(text).toHaveValue("We agreed to retry twice.");
    expect(insert).not.toHaveBeenCalled();
    await text.fill("We agreed to retry three times.");
    await button("Add to message").click();
    await expect.poll(() => dialog().query()).toBeNull();
    expect(api.drafts.at(-1)!.input).toMatchObject({ action: "validate", revision: "rev-2" });
    expect(insert).toHaveBeenCalledExactlyOnceWith("We agreed to retry three times.", {
      ensureLeadingBoundary: true,
    });
    expect(message()).toBe("My half-written question\nWe agreed to retry three times.");
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["stale", "The chat changed since this was checked. Nothing was added."],
    ["blocked", "A summary can't be prepared for this chat any more. Nothing was added."],
  ])("adds nothing when the check says %s", async (status, said) => {
    using _api = server({ on: { validate: () => ({ ...source, status }) } });
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    await button("Generate summary").click();
    await button("Add to message").click();
    await expectText(said);
    expect(page.getByRole("textbox", { name: "Summary" }).query()).toBeNull();
    expect(insert).not.toHaveBeenCalled();
  });

  it("keeps the summary when the message box cannot take it", async () => {
    using _api = server();
    insert.mockReturnValue(false);
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    await button("Generate summary").click();
    await button("Add to message").click();
    await expectText("The message box can't take text right now.");
    await expect
      .element(page.getByRole("textbox", { name: "Summary" }))
      .toHaveValue("We agreed to retry twice.");
  });
});

describe("leaving", () => {
  it("stops a cancelled generation and ignores its late answer", async () => {
    const late = Promise.withResolvers<object>();
    using api = server({ on: { generate: () => late.promise } });
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    await button("Generate summary").click();
    await expectText("Writing the summary…");
    await button("Cancel generation").click();
    expect(api.drafts.at(-1)!.signal!.aborted).toBe(true);
    late.resolve(summary);
    await expectText("Cancelled. The account may already have used some quota.");
    expect(page.getByRole("textbox", { name: "Summary" }).query()).toBeNull();
  });

  it.each([
    ["the dialog is closed", () => userEvent.keyboard("{Escape}")],
    [
      "another target model is picked",
      (thread: ReturnType<typeof orchestratorChat>) => thread.pick("gpt-small"),
    ],
    [
      "the chat is given another role",
      (thread: ReturnType<typeof orchestratorChat>) =>
        useOrchestrators.setState({
          byRelay: {
            [relayKey({ environmentId, relayOrigin: "" })]: {
              main: thread.threadId,
              projects: {},
            },
          },
        }),
    ],
  ])("drops a running generation when %s", async (_name, leave) => {
    const late = Promise.withResolvers<object>();
    using api = server({ on: { generate: () => late.promise } });
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    // The dialog covers the composer, so the change comes in from outside it, as a sync would.
    await button("Generate summary").click();
    await expect.poll(api.actions).toEqual(["preview", "generate"]);
    await leave(thread);
    await expect.poll(() => dialog().query()).toBeNull();
    expect(api.drafts[1]!.signal!.aborted).toBe(true);
    late.resolve(summary);
    await prepare().click();
    await expect.element(button("Generate summary")).toBeVisible();
    expect(page.getByRole("textbox", { name: "Summary" }).query()).toBeNull();
    expect(insert).not.toHaveBeenCalled();
  });

  it("explains an unbound destination and checks again without generating", async () => {
    let bound = false;
    using api = server({
      on: {
        preview: () =>
          bound
            ? { ...source, status: "ready" }
            : {
                status: "blocked",
                remedy: "account_required",
                scope: "private failure detail",
                count: 0,
                revision: "",
              },
      },
    });
    const thread = orchestratorChat([codex, claude(), claudeWork], "codex");
    await using _screen = await render(thread.element());
    thread.pick("claude-opus", "claudeAgent");
    await prepare().click();
    await expectText("Manage workspaces → Claude");
    expect(dialog().element().textContent).not.toContain("private failure detail");
    expect(button("Generate summary").query()).toBeNull();
    bound = true;
    await button("Check again").click();
    await expect.element(button("Generate summary")).toBeEnabled();
    expect(api.actions()).toEqual(["preview", "preview"]);
    expect(send).not.toHaveBeenCalled();
  });

  it("offers a manual target retry when the writer reaches its limit, then checks the account before insertion", async () => {
    let exhausted = true;
    using api = server({
      on: {
        generate: () =>
          exhausted
            ? { ...source, status: "blocked", remedy: "quota", scope: "private failure detail" }
            : summary,
        validate: () => ({
          status: "blocked",
          remedy: "account_changed",
          scope: "private failure detail",
          count: 0,
          revision: "",
        }),
      },
    });
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    await button("Generate summary").click();
    await expectText("This account has reached its usage limit.");
    expect(dialog().element().textContent).not.toContain("private failure detail");
    exhausted = false;
    await radio(/^Target model/).click();
    expect(api.actions()).toEqual(["preview", "generate"]);
    await button("Generate summary").click();
    await button("Add to message").click();
    await expectText("Confirm the changed login");
    expect(dialog().element().textContent).not.toContain("private failure detail");
    expect(api.actions()).toEqual(["preview", "generate", "generate", "validate"]);
    expect(api.drafts[2]?.input.instanceId).toBe("codex");
    expect(insert).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("stops at a blocked preview and at a stale one checks again only on request", async () => {
    const statuses = ["stale", "blocked"];
    using api = server({ on: { preview: () => ({ ...source, status: statuses.shift()! }) } });
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    await expectText("The chat changed since this was checked.");
    expect(api.actions()).toEqual(["preview"]);
    await button("Check again").click();
    await expectText("A summary can't be prepared for this chat any more.");
    expect(button("Generate summary").query()).toBeNull();
    await button("Close").click();
    await expect.poll(() => dialog().query()).toBeNull();
  });
});

describe("earlier history", () => {
  const decision = "We decided to keep the blue release train.";
  /** A saved chat from before memory was ever on: nothing is recorded for it. */
  const neverRecorded = (input: Draft) =>
    input.includeEarlier
      ? { status: "ready", revision: "rev-earlier", scope: "2 earlier messages.", count: 2 }
      : { status: "ready", revision: "rev-recorded", scope: "Nothing is recorded.", count: 0 };

  it("is left out until ticked, then one call to the target returns the decision", async () => {
    using api = server({
      on: {
        preview: neverRecorded,
        generate: () => ({
          ...neverRecorded({ action: "generate", includeEarlier: true }),
          status: "generated",
          text: decision,
        }),
      },
    });
    const thread = orchestratorChat([claude(100), codex]);
    await using _screen = await render(thread.element());
    await open(thread);
    await expectText("There is nothing to summarise with this choice. Nothing is recorded.");
    await expectText(
      "For this summary only, include eligible saved messages and replies from when memory was off or wasn’t recording.",
    );
    await expectText("If This chat is unticked, those messages stay out.");
    await expect.element(earlier()).not.toBeChecked();
    expect(button("Generate summary").query()).toBeNull();

    await earlier().click();
    await expectText("2 messages · What’s included");
    await expectText("Opus on Claude has no usage left.");
    await radio(/^Target model/).click();
    await expectText("Generate sends that history to GPT on Codex");
    expect(api.actions()).toEqual(["preview", "preview"]);
    for (const asked of api.drafts) {
      expect(asked.input).not.toHaveProperty("consent");
      expect(asked.input).not.toHaveProperty("instanceId");
      expect(asked.input).not.toHaveProperty("model");
    }

    await button("Generate summary").click();
    await expect.element(page.getByRole("textbox", { name: "Summary" })).toHaveValue(decision);
    expect(insert).not.toHaveBeenCalled();
    await button("Add to message").click();
    await expect.poll(() => dialog().query()).toBeNull();

    expect(api.drafts.map(({ input }) => [input.action, input.includeEarlier])).toEqual([
      ["preview", false],
      ["preview", true],
      ["generate", true],
      ["validate", true],
    ]);
    expect(api.drafts[2]!.input).toMatchObject({
      revision: "rev-earlier",
      instanceId: "codex",
      model: "gpt-main",
      consent: true,
    });
    expect(message()).toBe(decision);
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps an incomplete history warning visible while an outdated decision is edited", async () => {
    const warning =
      "Some messages were omitted or shortened. Check for decisions that changed later.";
    const partial = {
      status: "ready",
      revision: "bounded",
      count: 24,
      warning,
      scope: "18 messages over the limit of 24.",
    };
    using api = server({
      on: {
        preview: (input) => (input.includeEarlier ? partial : neverRecorded(input)),
        generate: () => ({ ...partial, status: "generated", text: "Use SQLite." }),
      },
    });
    const thread = orchestratorChat([claude(100), codex]);
    await using _screen = await render(thread.element());
    await open(thread);
    await earlier().click();
    await expect.element(page.getByText(warning)).toBeVisible();
    await radio(/^Target model/).click();
    await button("Generate summary").click();
    const summary = page.getByRole("textbox", { name: "Summary" });
    await expect.element(summary).toHaveValue("Use SQLite.");
    await expect.element(page.getByText(warning)).toBeVisible();
    await summary.fill("Use PostgreSQL.");
    await expect.element(page.getByText(warning)).toBeVisible();
    expect(api.actions()).toEqual(["preview", "preview", "generate"]);
    expect(insert).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("drops the earlier count, result and revision when it is unticked", async () => {
    using api = server({ on: { preview: neverRecorded } });
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    await earlier().click();
    await button("Generate summary").click();
    await button("Start over").click();
    await earlier().click();
    await expectText("There is nothing to summarise with this choice.");
    expect(button("Generate summary").query()).toBeNull();
    expect(page.getByRole("textbox", { name: "Summary" }).query()).toBeNull();
    expect(api.drafts.at(-1)!.input).toMatchObject({ action: "preview", includeEarlier: false });
    expect(api.drafts.at(-1)!.input).not.toHaveProperty("revision");
  });

  it("ignores a count that arrives after the choice moved on", async () => {
    const late = Promise.withResolvers<object>();
    using api = server({
      on: { preview: (input) => (input.includeEarlier ? late.promise : neverRecorded(input)) },
    });
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    await earlier().click();
    await expectText("Checking what would be summarised…");
    await earlier().click();
    expect(api.drafts[1]!.signal!.aborted).toBe(true);
    late.resolve(neverRecorded({ action: "preview", includeEarlier: true }));
    await expectText("There is nothing to summarise with this choice.");
    await expect.element(earlier()).not.toBeChecked();
    expect(button("Generate summary").query()).toBeNull();
  });

  it("is unticked again in a dialog opened anew", async () => {
    using api = server({ on: { preview: neverRecorded } });
    const thread = orchestratorChat();
    await using _screen = await render(thread.element());
    await open(thread);
    await earlier().click();
    await button("Cancel").click();
    await prepare().click();
    await expect.element(earlier()).not.toBeChecked();
    await expect.poll(() => api.drafts.at(-1)!.input.includeEarlier).toBe(false);
  });
});

// The boundary as it stands: the notice, and so the preparation, follows a change of provider only.
it.each([
  ["another model on the same account", "claude-sonnet", "claudeAgent"],
  ["another account of the same provider", "claude-opus", "claude_work"],
])("offers nothing for %s", async (_name, model, instanceId) => {
  using _api = server();
  const thread = orchestratorChat();
  await using _screen = await render(thread.element());
  thread.pick(model, instanceId);
  await button("Send").click();
  expect(send).toHaveBeenCalledOnce();
  expect(prepare().query()).toBeNull();
  expect(page.getByText(/Switching to/).query()).toBeNull();
  expect(ask).not.toHaveBeenCalled();
});

it("leaves an ordinary chat's switch as it was, with Send working", async () => {
  using api = server({ continuity: false });
  const thread = orchestratorChat();
  await using _screen = await render(thread.element());
  thread.pick("gpt-main");
  await expect.element(page.getByText("Switching to Codex starts a new session.")).toBeVisible();
  expect(prepare().query()).toBeNull();
  await button("Send").click();
  expect(send).toHaveBeenCalledOnce();
  expect(api.drafts).toEqual([]);
});

it("leaves Send working while the preparation is only offered", async () => {
  using api = server();
  const thread = orchestratorChat();
  await using _screen = await render(thread.element());
  thread.pick("gpt-main");
  await expect.element(prepare()).toBeVisible();
  await button("Send").click();
  expect(send).toHaveBeenCalledOnce();
  expect(api.drafts).toEqual([]);
});

it("opens this machine's memory settings and changes nothing on the way", async () => {
  using api = server();
  const thread = orchestratorChat();
  await using screen = await render(thread.element());
  await open(thread);
  await page.getByText("Memory after the switch").click();
  await expectText("Layered, the default, keeps provider memory and adds Banneret notes.");
  await expectText("set per workspace on this machine");
  await button("Memory settings").click();
  await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings/memory");
  expect(screen.router?.state.location.search).toEqual({ machine: environmentId });
  expect(api.actions()).toEqual(["preview"]);
});

it("stays usable at a phone's width", async () => {
  const before = [window.innerWidth, window.innerHeight] as const;
  await page.viewport(390, 700);
  await using restore = new AsyncDisposableStack();
  restore.defer(() => page.viewport(...before));
  using _api = server();
  const thread = orchestratorChat();
  await using _screen = await render(thread.element());
  thread.pick("gpt-main");
  await expect.element(prepare()).toBeVisible();
  expectInside(prepare().element(), windowRect(), "the banner action");
  await prepare().click();
  await expect.element(button("Generate summary")).toBeEnabled();
  const box = dialog().element() as HTMLElement;
  expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1);
  expectInside(button("Generate summary").element(), windowRect(), "Generate");
  expectInside(button("Cancel").element(), windowRect(), "Cancel");
  expectNoPageScroll();
});

forEachViewport(
  "switch warning at small sizes",
  async (at) => {
    const warning =
      "Some messages were omitted or shortened. Check for decisions that changed later.";
    const scope =
      "From this chat’s saved turns. The first 4 you typed and the newest 20 others. Left out: 18 messages over the limit of 24. Attachments, tool output, files and notes are never read.";
    const partial = { revision: "bounded", count: 24, scope, warning };
    using _api = server({
      on: {
        preview: () => ({ ...partial, status: "ready" }),
        generate: () => ({ ...partial, status: "generated", text: "Use SQLite." }),
      },
    });
    const thread = orchestratorChat([codex, claude()], "codex");
    await using _screen = await render(<div className="px-4">{thread.element()}</div>);
    thread.pick("claude-opus", "claudeAgent");
    await expect.element(prepare()).toBeVisible();
    const notice = page.getByText("Switching to Claude Code starts a new session.").element();
    expectInside(notice, windowRect(), "switch title");
    expect(
      page
        .getByRole("button", { name: /^Show (full title|details|title details|notice details)/ })
        .elements(),
    ).toHaveLength(0);
    await at.screenshot("notice");
    await prepare().click();
    await earlier().click();
    const alert = page.getByText(warning);
    await expect.element(alert).toBeVisible();
    expectInside(alert.element(), windowRect(), "preview warning");
    expectInside(page.getByText("Memory after the switch").element(), windowRect(), "memory");
    await at.screenshot("preview");
    await page.getByText("24 messages · What’s included").click();
    await expect.element(page.getByText(scope)).toBeVisible();
    await page.getByText("24 messages · What’s included").click();
    await button("Generate summary").click();
    await expect.element(button("Add to message")).toBeVisible();
    expectInside(alert.element(), windowRect(), "review warning");
    await at.screenshot("review");
  },
  [
    { id: "390x760", width: 390, height: 760, deviceScaleFactor: 1 },
    { id: "1280x720", width: 1280, height: 720, deviceScaleFactor: 1 },
  ],
);

forEachViewport("the switch preparation stays inside the window", async (at) => {
  using _api = server({
    on: { generate: () => ({ ...summary, text: "A long line of the summary. ".repeat(80) }) },
  });
  const thread = orchestratorChat();
  await using _screen = await render(thread.element());
  thread.pick("gpt-main");
  await expect.element(prepare()).toBeVisible();
  expectInside(prepare().element(), windowRect(), "the banner action");
  await at.screenshot("offered");
  await prepare().click();
  await expect.element(button("Generate summary")).toBeVisible();
  const inside = () => {
    const box = dialog().element() as HTMLElement;
    expectInside(box, windowRect(), "the dialog");
    expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1);
    expectNoPageScroll();
  };
  inside();
  expectInside(button("Generate summary").element(), windowRect(), "Generate");
  await at.screenshot("ready");
  await button("Generate summary").click();
  await expect.element(button("Add to message")).toBeVisible();
  inside();
  expectInside(button("Add to message").element(), windowRect(), "Add to message");
  await at.screenshot("review");
});
