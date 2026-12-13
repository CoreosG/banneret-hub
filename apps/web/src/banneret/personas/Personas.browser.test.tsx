// Banneret Hub: company personas in the app shell. The behaviour cases run the Hub's persona desk
// against the fake relay (scripts/banneret/personas-browser.mjs); the layout cases come last.
import { EnvironmentId, ThreadId, PERSONA_CHAT_PREFIX } from "@t3tools/contracts";
import { usePersonaChat } from "./PersonaChat";
import type {
  BanneretFeedState,
  PersonaFeature,
  PersonaHubAction,
  PersonaHubResult,
  PersonaHubSettings,
} from "@t3tools/contracts";
import { useSearch } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import { mountHub } from "../chat/chatsHub.testkit";
import { NeedsPage } from "../NeedsPage";
import { feedRpc } from "../relayFeedStore";
import {
  expectClickable,
  expectInside,
  windowRect,
  expectNoPageScroll,
  expectUnclipped,
  forEachViewport,
} from "../test/viewports";
import { PersonasPage, type PersonaTab } from "./PersonasPage";
import { personaRpc, resetPersonaCatalogs } from "./personasStore";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    personas: (operation: string, arg?: unknown) => Promise<unknown>;
  }
}

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", { spy: true });
vi.mock("../../state/session", { spy: true });

const ALL: PersonaFeature = {
  dutyTimeoutSeconds: 3600,
  permissions: ["use", "assume", "approve", "reports", "manage"],
};
const RELEASE = "release-guide";

function PersonasRoute() {
  const search = useSearch({ strict: false }) as { persona?: string; tab?: PersonaTab };
  return (
    <PersonasPage
      {...(search.persona && { personaId: search.persona })}
      {...(search.tab && { tab: search.tab })}
    />
  );
}

const main = () => page.getByRole("main");
const sidebar = () => page.getByRole("button", { name: "Personas", exact: true });
const duty = () => main().getByTestId("persona-duty").first();

function PersonaChatFooter() {
  return usePersonaChat({
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make(PERSONA_CHAT_PREFIX + "release"),
  }).footer;
}

/**
 * A company on the fake relay, with ada as the Hub's person. `answer` replaces the relay's answer
 * to one action, for states the fake cannot reach.
 */
async function company(
  resources: AsyncDisposableStack,
  options: {
    feature?: PersonaFeature | null;
    viewOnly?: boolean;
    empty?: boolean;
    dutyLoop?: boolean;
    answer?: (action: PersonaHubAction) => PersonaHubResult | undefined;
    feed?: Partial<BanneretFeedState>;
  } = {},
) {
  resetPersonaCatalogs();
  const { viewOnly, empty, dutyLoop } = options;
  await commands.personas("start", { viewOnly, empty, dutyLoop });
  resources.defer(async () => {
    await commands.personas("stop");
  });
  resources
    .use(vi.spyOn(personaRpc, "run"))
    .mockImplementation(
      async (_, action) =>
        options.answer?.(action) ?? (commands.personas("ada", action) as Promise<PersonaHubResult>),
    );
  const feature =
    options.feature === undefined
      ? options.viewOnly
        ? { dutyTimeoutSeconds: 3600, permissions: [] }
        : ALL
      : options.feature;
  const hub = await mountHub(resources, {
    call: async () => {
      throw new Error("Chat is not part of these tests.");
    },
    feed: {
      sections: ["today", "needs", "team"],
      ...(feature && { personas: feature }),
      ...options.feed,
    },
    pages: { "/session": PersonaChatFooter, "/personas": PersonasRoute, "/needs": NeedsPage },
  });
  const open = async (href: string) => {
    await hub.router.navigate({ href });
  };
  return { ...hub, open };
}

const assume = async () => {
  await main().getByRole("button", { name: "Assume duty" }).click();
  const dialog = page.getByRole("dialog", { name: "Assume duty" });
  await expect
    .element(dialog.getByRole("combobox", { name: "Model" }))
    .toHaveTextContent("codex · release-model");
  await dialog.getByRole("button", { name: "Assume duty" }).click();
  await expect.element(duty()).toHaveTextContent("On duty · You");
};

it("hides Personas while the relay does not advertise them", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources, { feature: null });
  await expect.element(page.getByRole("button", { name: "Team", exact: true })).toBeVisible();
  await expect.element(sidebar()).not.toBeInTheDocument();
  await hub.open("/personas");
  await expect
    .element(main().getByText("Company personas are off in this workspace."))
    .toBeVisible();
  expect(vi.mocked(personaRpc.run)).not.toHaveBeenCalled();
});

it("assumes duty, keeps a hand-off note and hands it to the next holder at release", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  await company(resources);
  await sidebar().click();
  const catalog = main().getByRole("region", { name: "Company personas" });
  await expect.element(catalog.getByText("Release guide")).toBeVisible();
  await expect.element(catalog.getByText("Waiting for an approved version")).toBeVisible();
  await catalog.getByText("Release guide").click();
  await expect.element(main().getByRole("heading", { name: "Release guide" })).toBeVisible();
  await expect.element(duty()).toHaveTextContent("No one on duty");
  await expect
    .element(main().getByRole("region", { name: "Hand-off note" }))
    .not.toBeInTheDocument();

  await assume();
  const note = main().getByRole("region", { name: "Hand-off note" });
  await expect.element(note.getByText("Not written yet").first()).toBeVisible();
  await expect.element(main().getByRole("button", { name: "Queue" })).toBeVisible();
  expect(
    await commands.personas("kim", {
      kind: "assume",
      personaId: RELEASE,
      model: {
        provider: "codex",
        id: "release-model",
      },
    }),
  ).toEqual({ kind: "held" });

  await note.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("dialog", { name: "Edit hand-off note" });
  await edit.getByLabelText("Goal").fill("Publish the December notes.");
  await edit.getByRole("button", { name: "Save note" }).click();
  await expect.element(note.getByText("Publish the December notes.")).toBeVisible();

  await main().getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Release duty" }).click();
  const release = page.getByRole("dialog", { name: "Release duty" });
  await expect.element(release.getByLabelText("Goal")).toHaveValue("Publish the December notes.");
  await release.getByLabelText("Done").fill("Checked every link.");
  await release.getByRole("button", { name: "Release duty" }).click();
  await expect.element(duty()).toHaveTextContent("No one on duty");
  await expect.element(note).not.toBeInTheDocument();
  await expect.element(main().getByRole("button", { name: "Assume duty" })).toBeVisible();

  const next = await commands.personas("kim", {
    kind: "assume",
    personaId: RELEASE,
    model: { provider: "codex", id: "release-model" },
  });
  expect(next).toMatchObject({
    item: { note: { goal: "Publish the December notes.", done: "Checked every link." } },
  });
});

it("shows another holder without the note or the queue, and refuses a second assume", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  await commands.personas("kim", {
    kind: "assume",
    personaId: RELEASE,
    model: { provider: "codex", id: "release-model" },
  });
  await hub.open(`/personas?persona=${RELEASE}`);
  await expect.element(duty()).toHaveTextContent("On duty · kim");
  await expect.element(main().getByRole("button", { name: "Assume duty" })).not.toBeInTheDocument();
  await expect.element(main().getByRole("button", { name: "Queue" })).not.toBeInTheDocument();
  await expect
    .element(main().getByRole("region", { name: "Hand-off note" }))
    .not.toBeInTheDocument();
  // This person manages personas, so the menu leads to settings and offers nothing about the duty.
  await main().getByRole("button", { name: "More actions" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Open company settings" })).toBeVisible();
  await expect
    .element(page.getByRole("menuitem", { name: "Release duty" }))
    .not.toBeInTheDocument();
});

it("offers the holder auto-post where the duty loop runs, off until they turn it on", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources, { dutyLoop: true });
  await hub.open(`/personas?persona=${RELEASE}`);
  const autoPost = () => main().getByRole("switch", { name: "Auto-post reports" });
  await expect.element(main().getByRole("button", { name: "Assume duty" })).toBeVisible();
  await expect.element(autoPost()).not.toBeInTheDocument();

  await assume();
  await expect.element(autoPost()).toBeEnabled();
  await expect.element(autoPost()).not.toBeChecked();
  await autoPost().click();
  await expect.element(autoPost()).toBeChecked();

  // The choice is the server's, so coming back to the page shows it.
  await hub.open("/personas");
  await expect.element(autoPost()).not.toBeInTheDocument();
  await hub.open(`/personas?persona=${RELEASE}`);
  await expect.element(autoPost()).toBeChecked();
});

it("loads the approved bundle when a new version makes the duty stale", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  await hub.open(`/personas?persona=${RELEASE}`);
  await assume();
  await commands.personas("approve", "Review release notes and their dates.");
  await hub.open("/personas");
  await hub.open(`/personas?persona=${RELEASE}`);
  await expect.element(duty()).toHaveTextContent("Bundle out of date · You");
  await expect.element(main().getByRole("button", { name: "Queue" })).not.toBeInTheDocument();
  await main().getByRole("button", { name: "Load approved bundle" }).click();
  await expect.element(duty()).toHaveTextContent("On duty · You");
  await expect.element(main().getByRole("button", { name: "Queue" })).toBeVisible();
});

it("keeps a view-only person to the duty status", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources, { viewOnly: true });
  await hub.open(`/personas?persona=${RELEASE}`);
  await expect.element(duty()).toHaveTextContent("No one on duty");
  await expect.element(main().getByRole("button", { name: "Assume duty" })).not.toBeInTheDocument();
  await expect
    .element(main().getByRole("navigation", { name: "Release guide" }))
    .not.toBeInTheDocument();
});

/** The settings tab of a persona with an earlier bundle version, with its list open. */
async function earlierVersions(
  resources: AsyncDisposableStack,
  options: Parameters<typeof company>[1] = {},
) {
  const hub = await company(resources, options);
  await commands.personas("approve", "Review release notes and their dates.");
  await hub.open(`/personas?persona=${RELEASE}&tab=settings`);
  const bundle = main().getByRole("region", { name: "Bundle" });
  await bundle.getByText("Earlier versions", { exact: true }).click();
  return bundle;
}

const restores = () =>
  vi.mocked(personaRpc.run).mock.calls.filter(([, action]) => action.kind === "restoreBundle");

it("shows an earlier bundle version read only, and restores it from the same dialog", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  const bundle = await earlierVersions(resources);
  const view = bundle.getByRole("button", { name: "View version 1" });
  const dialog = page.getByRole("dialog", { name: "Version 1" });
  await view.click();
  await expect.element(dialog.getByText("Review release notes.", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("No extra tools.")).toBeVisible();
  await expect.element(dialog.getByRole("textbox")).not.toBeInTheDocument();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  // Reading a version changes nothing.
  expect(restores()).toHaveLength(0);
  await view.click();
  await dialog.getByRole("button", { name: "Restore this version" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(restores()).toHaveLength(1);
  // The copy is a new version that waits for approval.
  await expect
    .element(bundle.getByText("Version 2 approved · Version 3 ready for review"))
    .toBeVisible();
});

it("offers no restore for a version the relay will not show", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  const bundle = await earlierVersions(resources, {
    answer: (action) => (action.kind === "bundleVersion" ? { kind: "forbidden" } : undefined),
  });
  await bundle.getByRole("button", { name: "View version 1" }).click();
  const dialog = page.getByRole("dialog", { name: "Version 1" });
  await expect.element(dialog.getByText("Your role does not allow this.")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Restore this version" })).toBeDisabled();
});

it("restores an earlier version from its row", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  const bundle = await earlierVersions(resources);
  await bundle.getByRole("button", { name: "Restore version 1" }).click();
  await expect
    .element(bundle.getByText("Version 2 approved · Version 3 ready for review"))
    .toBeVisible();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect((await stored()).bundle?.instructions).toBe("Review release notes.");
});

/** The persona's settings as the relay holds them now. */
async function stored(): Promise<PersonaHubSettings> {
  const result = (await commands.personas("ada", {
    kind: "settings",
    personaId: RELEASE,
  })) as PersonaHubResult;
  if (result.kind !== "settings") throw new Error("No settings: " + result.kind);
  return result.settings;
}

/** The release persona's settings tab. */
async function openSettings(resources: AsyncDisposableStack) {
  const hub = await company(resources);
  await hub.open(`/personas?persona=${RELEASE}&tab=settings`);
  await expect.element(main().getByRole("region", { name: "Bundle" })).toBeVisible();
}

const press = (name: string) => main().getByRole("button", { name, exact: true }).click();

it("adds a tool and bundle settings as a new version, and takes the tool away again", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  await openSettings(resources);
  await press("Edit bundle");
  const dialog = page.getByRole("dialog", { name: "Edit bundle" });
  const save = dialog.getByRole("button", { name: "Save new version" });
  await dialog.getByRole("button", { name: "Add tool" }).click();
  // A tool with no name cannot be saved.
  await expect.element(save).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Tool 1", exact: true }).fill("banneret_needs_you");
  await dialog.getByRole("textbox", { name: "Tool 1 permission" }).fill("merge.approve");
  await dialog.getByRole("checkbox", { name: "Tool 1 works on a repository" }).click();
  const settings = dialog.getByRole("textbox", { name: "Settings (JSON)" });
  await settings.fill("not json");
  await expect.element(dialog.getByText(/Write the settings as one JSON object/)).toBeVisible();
  await expect.element(save).toBeDisabled();
  await settings.fill('{ "maxReviewRounds": 2 }');
  await save.click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect
    .element(main().getByText("Version 1 approved · Version 2 ready for review"))
    .toBeVisible();
  const saved = (await stored()).bundle!;
  expect(saved.tools).toEqual([
    { name: "banneret_needs_you", repositoryAccess: true, permission: "merge.approve" },
  ]);
  expect(JSON.parse(saved.settings)).toEqual({ maxReviewRounds: 2 });

  await press("Edit bundle");
  await dialog.getByRole("button", { name: "Remove tool 1" }).click();
  await save.click();
  await expect.element(dialog).not.toBeInTheDocument();
  const without = (await stored()).bundle!;
  expect(without.tools).toEqual([]);
  expect(JSON.parse(without.settings)).toEqual({ maxReviewRounds: 2 });
});

it("delegates a permission with a condition, and takes it away again", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  await openSettings(resources);
  await expect.element(main().getByText("The persona grants no permissions.")).toBeVisible();
  await press("Edit permissions");
  const dialog = page.getByRole("dialog", { name: "Delegated permissions" });
  await dialog.getByRole("button", { name: "Add permission" }).click();
  await dialog.getByRole("textbox", { name: "Permission 1", exact: true }).fill("merge.approve");
  await dialog.getByRole("checkbox", { name: "Permission 1: Checks pass" }).click();
  await dialog.getByRole("button", { name: "Save permissions" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(main().getByText(/^merge\.approve · only while /)).toBeVisible();
  expect((await stored()).delegations).toEqual([
    { permission: "merge.approve", conditions: [{ kind: "checks_passed" }] },
  ]);

  await press("Edit permissions");
  await dialog.getByRole("button", { name: "Remove permission 1" }).click();
  await dialog.getByRole("button", { name: "Save permissions" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(main().getByText("The persona grants no permissions.")).toBeVisible();
  expect((await stored()).delegations).toEqual([]);
});

it("removes one request rule and keeps the other", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  await openSettings(resources);
  const dialog = page.getByRole("dialog", { name: "Request rules" });
  for (const type of ["release-review", "docs-review"]) {
    await press("Edit rules");
    await dialog.getByRole("textbox", { name: "Request type" }).fill(type);
    // This company's role list is not readable here, so the role is typed.
    await dialog.getByRole("textbox", { name: "Requester role" }).fill("staff");
    await dialog.getByRole("button", { name: "Save rules" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
  }
  const remove = main().getByRole("button", { name: "Remove rule release-review for staff" });
  await remove.click();
  await expect.element(remove).not.toBeInTheDocument();
  await expect
    .element(main().getByRole("button", { name: "Remove rule docs-review for staff" }))
    .toBeVisible();
  expect((await stored()).rules).toEqual([
    { requestType: "docs-review", role: "staff", handling: "approval" },
  ]);
});

it("lists a persona approval once in Needs you, and the first decision wins", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  const asked = (await commands.personas("request", "Check the release screenshots.")) as {
    id: string;
    createdAt: string;
  };
  // The relay's own Needs item for the same request.
  vi.mocked(feedRpc.needs).mockResolvedValue({
    joined: true,
    value: {
      items: [
        {
          id: "persona-need-" + asked.id.slice(0, 32),
          personaRequestId: asked.id,
          kind: "review_question",
          title: "A request needs your decision",
          createdAt: asked.createdAt,
        },
        {
          id: "other",
          kind: "pr_approval",
          title: "Review the install notes",
          createdAt: asked.createdAt,
        },
      ],
      nextCursor: null,
    },
    fetchedAt: asked.createdAt,
  });
  await hub.publishFeed({ revision: 2, needsCount: 2 });
  await hub.open("/needs");
  const approvals = main().getByRole("region", { name: "Persona approvals" });
  await expect.element(approvals.getByText("Check the release screenshots.")).toBeVisible();
  await expect.element(approvals.getByText("Release guide · Requested by ria")).toBeVisible();
  await expect.element(main().getByText("Review the install notes")).toBeVisible();
  await expect.element(main().getByText("A request needs your decision")).not.toBeInTheDocument();

  await expect.element(page.getByTestId("needs-count")).toHaveTextContent("2");
  await approvals.getByText("Check the release screenshots.").click();
  await approvals.getByRole("button", { name: "Approve" }).click();
  await expect.element(approvals).not.toBeInTheDocument();
  expect(
    await commands.personas("kim", {
      kind: "decideRequest",
      personaId: RELEASE,
      requestId: asked.id,
      decision: "refuse",
      reason: "Too late.",
    }),
  ).toEqual({ kind: "closed" });
});

const grant = {
  id: "grant-1",
  permission: "board.signOff",
  requestId: "request-1",
  operator: { id: "p_kim", login: "kim" },
  requester: { id: "p_ria", login: "ria" },
  expiresAt: "2026-12-04T10:30:00.000Z",
  scope: {
    kind: "pull_request",
    repository: "github.com/example-org/example-app",
    number: 48,
    head: "b57c3d2918a4c4ae80d3cb5e406c8af756d20275",
  },
  conditions: ["checks_passed", "review_clear"],
} as const;
/** The grant cases read the time left at a fixed moment, 30 minutes before the grant expires. */
function grantClock(resources: AsyncDisposableStack) {
  resources.use(vi.spyOn(Date, "now")).mockReturnValue(Date.parse("2026-12-04T10:00:00.000Z"));
}
const withGrant = (action: PersonaHubAction): PersonaHubResult | undefined =>
  action.kind === "approvals"
    ? {
        kind: "approvals",
        items: [
          { personaId: RELEASE, personaName: "Release guide", requests: [], grants: [grant] },
        ],
      }
    : undefined;

it("drops previous approvals and the decline dialog when approval permission changes", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources, { answer: withGrant });
  await hub.open("/needs");
  const title = main().getByText("Sign off for an agent");
  await title.click();
  await main().getByRole("button", { name: "Decline", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Decline grant" });
  await expect.element(dialog).toBeVisible();
  await hub.publishFeed({ revision: 3, personas: { ...ALL, permissions: ["use"] } });
  await expect.element(title).not.toBeInTheDocument();
  await expect.element(dialog).not.toBeInTheDocument();
  const pending = Promise.withResolvers<PersonaHubResult>();
  vi.mocked(personaRpc.run)
    .mockClear()
    .mockImplementation(async (_, action) =>
      action.kind === "approvals" ? pending.promise : { kind: "unavailable" },
    );
  await hub.publishFeed({ revision: 4, personas: ALL });
  await vi.waitFor(() =>
    expect(personaRpc.run).toHaveBeenCalledWith(expect.anything(), { kind: "approvals" }),
  );
  expect(dialog.elements()).toHaveLength(0);
  expect(title.elements()).toHaveLength(0);
  pending.resolve({ kind: "approvals", items: [] });
  await expect.element(title).not.toBeInTheDocument();
  await expect.element(dialog).not.toBeInTheDocument();
});

it("counts grants, held reports and memory once across the sidebar and inbox", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  grantClock(resources);
  let memoryPending = true;
  const persona = { personaId: RELEASE, personaName: "Release guide" };
  const hub = await company(resources, {
    feed: { needsCount: 0 },
    answer: (action) => {
      if (action.kind === "heldReports")
        return {
          kind: "heldReports",
          autoPost: [],
          dutyLoop: true,
          items: [
            {
              ...persona,
              requestId: "r1",
              request: "Review release",
              requester: grant.requester,
              text: "Approved",
              at: "2026-12-04T09:00:00Z",
            },
          ],
        };
      if (action.kind === "memoryProposals")
        return {
          kind: "memoryProposals",
          items: memoryPending
            ? [
                {
                  ...persona,
                  id: "note1",
                  text: "Remember the checklist",
                  proposedBy: grant.requester,
                },
              ]
            : [],
        };
      if (action.kind === "decideMemory") {
        memoryPending = false;
        return { kind: "decided" };
      }
      return withGrant(action);
    },
  });
  const badge = page.getByTestId("needs-count");
  await expect.element(badge).toHaveTextContent("3");
  await hub.open("/needs");
  await expect.element(main().getByText("3 items")).toBeVisible();
  for (const kind of ["approvals", "heldReports", "memoryProposals"]) {
    expect(
      vi.mocked(personaRpc.run).mock.calls.filter(([, action]) => action.kind === kind),
    ).toHaveLength(1);
  }
  await main().getByText("Memory note: Remember the checklist").click();
  await main().getByRole("button", { name: "Keep private" }).click();
  await expect.element(badge).toHaveTextContent("2");
  await expect.element(main().getByText("2 items")).toBeVisible();
  await expect
    .element(main().getByText("Memory note: Remember the checklist"))
    .not.toBeInTheDocument();
});

it("updates the sidebar after a chat proposal and a memory decision in persona settings", async () => {
  await using resources = new AsyncDisposableStack();
  const note = { id: "note1", text: "Remember the checklist", proposedBy: grant.requester };
  let pending = false;
  let saved: PersonaHubSettings | undefined;
  const hub = await company(resources, {
    feed: { needsCount: 0 },
    answer: (action) => {
      if (action.kind === "chat")
        return {
          kind: "chat",
          chat: {
            threadId: action.threadId,
            personaId: RELEASE,
            personaName: "Release guide",
            shared: [],
          },
        };
      if (action.kind === "proposeMemory") {
        pending = action.text === note.text;
        return { kind: "proposed" };
      }
      if (action.kind === "memoryProposals")
        return {
          kind: "memoryProposals",
          items: pending ? [{ ...note, personaId: RELEASE, personaName: "Release guide" }] : [],
        };
      if (action.kind === "decideMemory") pending = false;
      if (saved && (action.kind === "settings" || action.kind === "decideMemory"))
        return { kind: "settings", settings: { ...saved, proposals: pending ? [note] : [] } };
      return withGrant(action);
    },
  });
  saved = await stored();
  const badge = page.getByTestId("needs-count");
  await expect.element(badge).toHaveTextContent("1");
  await hub.open("/session");
  await page.getByRole("button", { name: "Propose a memory note" }).click();
  const dialog = page.getByRole("dialog", { name: "Propose a memory note" });
  await dialog.getByRole("textbox", { name: "Note" }).fill(note.text);
  await dialog.getByRole("button", { name: "Propose note" }).click();
  await expect.element(badge).toHaveTextContent("2");
  await hub.open(`/personas?persona=${RELEASE}&tab=settings`);
  vi.mocked(personaRpc.run).mockClear();
  await press("Keep private");
  await expect.element(main().getByText("Decision recorded")).toBeVisible();
  await expect.element(badge).toHaveTextContent("1");
  const reads = vi.mocked(personaRpc.run).mock.calls.map(([, action]) => action.kind);
  expect(reads.filter((kind) => kind === "memoryProposals")).toHaveLength(1);
  expect(reads).not.toContain("approvals");
  expect(reads).not.toContain("heldReports");
  await hub.open("/needs");
  await expect
    .element(main().getByText("Memory note: Remember the checklist"))
    .not.toBeInTheDocument();
});

it("retries only the failed persona read and keeps the working grant visible", async () => {
  await using resources = new AsyncDisposableStack();
  let attempts = 0;
  const hub = await company(resources, {
    feed: { needsCount: 0 },
    answer: (action) => {
      if (action.kind === "memoryProposals")
        return ++attempts === 1 ? { kind: "unavailable" } : { kind: "memoryProposals", items: [] };
      if (action.kind === "heldReports")
        return { kind: "heldReports", autoPost: [], dutyLoop: true, items: [] };
      return withGrant(action);
    },
  });
  await hub.open("/needs");
  const retry = main().getByRole("button", { name: "Retry persona approvals" });
  await expect.element(retry).toBeVisible();
  const grantRow = main().getByText("Sign off for an agent");
  await expect.element(grantRow).toBeVisible();
  await retry.click();
  await expect.element(retry).not.toBeInTheDocument();
  await expect.element(grantRow).toBeVisible();
  expect(attempts).toBe(2);
  expect(
    vi.mocked(personaRpc.run).mock.calls.filter(([, action]) => action.kind === "approvals"),
  ).toHaveLength(1);
});

it("keeps every inbox filter in view at phone width", async () => {
  await page.viewport(340, 740);
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources, { answer: withGrant, feed: { needsCount: 0 } });
  await hub.open("/needs");
  const filters = main().getByRole("group", { name: "Needs you filters" });
  const approvals = filters.getByText("Approvals", { exact: true });
  await expect.element(approvals).toBeVisible();
  for (const button of filters.element().querySelectorAll("button")) {
    expectInside(button, windowRect(), button.textContent!);
    const box = button.getBoundingClientRect();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(36);
    expectUnclipped(button, button.textContent!, "x");
  }
  await approvals.click();
  await expect.element(main().getByText("Sign off for an agent")).toBeVisible();
});

it("shows a grant's requester, pull request head, conditions and expiry", async () => {
  await page.viewport(1280, 800);
  await using resources = new AsyncDisposableStack();
  grantClock(resources);
  const hub = await company(resources, { answer: withGrant });
  await hub.open("/needs");
  const approvals = main().getByRole("region", { name: "Persona approvals" });
  await expect.element(approvals.getByText("Sign off for an agent")).toBeVisible();
  await expect
    .element(approvals.getByText("Release guide · Requested by ria · Run by kim"))
    .toBeVisible();
  await expect.element(approvals.getByText("Expires in 30 minutes")).toBeVisible();
  await approvals.getByText("Sign off for an agent").click();
  await expect
    .element(approvals.getByText("Pull request #48 in example-org/example-app at b57c3d2."))
    .toBeVisible();
  await expect
    .element(approvals.getByText("Only while checks pass and the review is clear."))
    .toBeVisible();
  await expect.element(approvals.getByRole("button", { name: "Approve grant" })).toBeVisible();
});

forEachViewport("personas catalog", async (at) => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  await hub.open("/personas");
  const catalog = main().getByRole("region", { name: "Company personas" });
  await expect.element(catalog.getByText("Knowledge steward")).toBeVisible();
  expectUnclipped(catalog.element(), "catalog");
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport("persona on duty", async (at) => {
  await using resources = new AsyncDisposableStack();
  const hub = await company(resources);
  const asked = (await commands.personas("request", "Check the release screenshots.")) as {
    id: string;
  };
  await commands.personas("kim", {
    kind: "decideRequest",
    personaId: RELEASE,
    requestId: asked.id,
    decision: "accept",
    reason: "Approved.",
  });
  await commands.personas("ada", {
    kind: "assume",
    personaId: RELEASE,
    model: { provider: "codex", id: "release-model" },
  });
  await commands.personas("ada", {
    kind: "note",
    personaId: RELEASE,
    note: {
      goal: "Prepare the release notes for the December update.",
      done: "Checked the changelog and linked the fixes.",
      next: "Verify the migration note against the release branch.",
    },
  });
  await hub.open(`/personas?persona=${RELEASE}`);
  const note = main().getByRole("region", { name: "Hand-off note" });
  await expect.element(note.getByText("Checked the changelog and linked the fixes.")).toBeVisible();
  await expect
    .element(
      main()
        .getByRole("list", { name: "Persona queue" })
        .getByText("Check the release screenshots."),
    )
    .toBeVisible();
  const more = main().getByRole("button", { name: "More actions" });
  expectClickable(more.element(), "More actions");
  expectUnclipped(note.element(), "hand-off note");
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport("persona approvals in Needs you", async (at) => {
  await using resources = new AsyncDisposableStack();
  grantClock(resources);
  const hub = await company(resources, { answer: withGrant });
  vi.mocked(feedRpc.needs).mockResolvedValue({
    joined: true,
    value: { items: [], nextCursor: null },
    fetchedAt: "2026-12-04T10:00:00.000Z",
  });
  await hub.publishFeed({ revision: 2, needsCount: 0 });
  await hub.open("/needs");
  await expect.element(main().getByText("Loading…")).not.toBeInTheDocument();
  const approvals = main().getByRole("region", { name: "Persona approvals" });
  await approvals.getByText("Sign off for an agent").click();
  const approve = approvals.getByRole("button", { name: "Approve grant" });
  await expect.element(approve).toBeVisible();
  expectClickable(approve.element(), "Approve grant");
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport("persona bundle editor with a tool", async (at) => {
  await using resources = new AsyncDisposableStack();
  await openSettings(resources);
  await press("Edit bundle");
  const dialog = page.getByRole("dialog", { name: "Edit bundle" });
  await dialog.getByRole("button", { name: "Add tool" }).click();
  await dialog.getByRole("textbox", { name: "Tool 1", exact: true }).fill("banneret_needs_you");
  const save = dialog.getByRole("button", { name: "Save new version" });
  expectClickable(save.element(), "Save new version");
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport("persona earlier version", async (at) => {
  await using resources = new AsyncDisposableStack();
  const bundle = await earlierVersions(resources);
  await bundle.getByRole("button", { name: "View version 1" }).click();
  const dialog = page.getByRole("dialog", { name: "Version 1" });
  await expect.element(dialog.getByText("Review release notes.", { exact: true })).toBeVisible();
  const restore = dialog.getByRole("button", { name: "Restore this version" });
  expectClickable(restore.element(), "Restore this version");
  expectUnclipped(dialog.element(), "the version dialog");
  expectNoPageScroll();
  await at.screenshot();
});
