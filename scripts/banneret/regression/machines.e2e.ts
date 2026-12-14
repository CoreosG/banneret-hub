// Machines in the sidebar and the New thread picker: one "No project · <machine>" group per
// machine, never a folder path, no group for a machine with no such chat; the picker offers
// "Group by machine" once another machine is added or only linked, and Alt+G toggles it.
import { ProviderInstanceId, ThreadId, WS_METHODS } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { run } from "../../scenarios/shell.ts";

import { makeState, rpcClient, runPromise } from "../../scenarios/t3.ts";
import { HUB_HOME, test, WEB } from "./hub.ts";
import { startMachine, type Machine } from "./machines.ts";
import { editSettings, noProjectId, startThread } from "./support.ts";
import { personClient } from "./sessions.ts";

type Screen = Parameters<Parameters<typeof test>[2]>[0]["screen"];
type Browser = Parameters<Parameters<typeof test>[2]>[0]["browser"];

const folders = (browser: Browser) =>
  browser.evaluate(() =>
    [...document.querySelectorAll('[data-testid="sidebar-project-folder"]')].map(
      (folder) => folder.textContent ?? "",
    ),
  );

/** Asks the machine's own server for its No project folder and starts a replayed chat there. */
async function noProjectChatOn(machine: Machine, title: string) {
  const { host } = await machine.ready;
  const projectId = await runPromise(
    Effect.scoped(
      Effect.flatMap(rpcClient(machine.home, host), (client) =>
        client[WS_METHODS.projectsEnsureScratch]({}),
      ),
    ),
  );
  await runPromise(
    makeState(machine.home).cli([
      "thread",
      "start",
      projectId.projectId,
      "Hello",
      "--title",
      title,
      "--provider",
      "devReplay",
      "--model",
      "multi-turn",
      "--wait",
      "--json",
    ]),
  );
}

async function addMachine(
  t3: { open: (path: string) => Promise<void> },
  screen: Screen,
  machine: Machine,
) {
  const { host, token } = await machine.ready;
  await t3.open("/settings/connections");
  await screen.getByRole("button", "Add environment").tap();
  const dialog = screen.getByRole("dialog");
  await dialog.getByPlaceholder("backend.example.com").fill(host);
  await dialog.getByPlaceholder("PAIRCODE").fill(token);
  await dialog.getByRole("button", "Add environment").tap();
  await screen.getByRole("button", "List", { exact: true }).tap();
  await expect(screen.getByRole("button", `More actions for ${machine.label}`)).toBeVisible({
    timeout: 60_000,
  });
}

async function expectGroupSwitch(screen: Screen, browser: Browser) {
  await expect(screen.getByRole("button", { name: "New thread", exact: true })).toBeVisible();
  await browser.keyboard.press("Control+Shift+O");
  const grouping = screen.getByRole("switch", "Group by machine");
  await expect(grouping).toBeVisible();
  await expect(grouping).toHaveAttribute("aria-checked", "false");
  await browser.keyboard.press("Alt+g");
  await expect(grouping).toHaveAttribute("aria-checked", "true");
  await browser.keyboard.press("Alt+g");
  await expect(grouping).toHaveAttribute("aria-checked", "false");
  await browser.keyboard.press("Escape");
}

test(
  "one No project group per machine, no paths, empty groups hidden; picker groups by machine",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("machines");
    const noProject = await noProjectId(app.baseUrl ?? "");
    for (const title of ["First loose chat", "Second loose chat"]) {
      await startThread({
        project: noProject,
        message: "Hello",
        provider: "devReplay",
        model: "multi-turn",
        title,
      });
    }
    const second = startMachine(app.baseUrl ?? "", "Workstation");
    try {
      await addMachine(t3, screen, second);
      await t3.open("/settings/labs");
      const boring = screen.getByRole("switch", "Boring sidebar (group by project)");
      await boring.tap();
      await expect(boring).toHaveAttribute("aria-checked", "true");
      await t3.open("/");

      await expect.poll(() => folders(browser)).toContain("No project · Scenario");
      let shown = await folders(browser);
      expect(shown.filter((name) => name.startsWith("No project"))).toEqual([
        "No project · Scenario",
      ]);
      expect(shown.join("\n")).not.toContain("/");

      await noProjectChatOn(second, "Workstation chat");
      await expect.poll(() => folders(browser)).toContain("No project · Workstation");
      shown = await folders(browser);
      expect(shown.filter((name) => name.startsWith("No project")).toSorted()).toEqual([
        "No project · Scenario",
        "No project · Workstation",
      ]);
      expect(shown.join("\n")).not.toContain("/");

      await expectGroupSwitch(screen, browser);
    } finally {
      await second.stop();
    }
  },
);

test(
  "the picker offers Group by machine for a machine that is only linked",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("linked");
    // With only one project the shortcut can open its composer directly.
    await t3.project("another-project");
    const restore = await editSettings((settings) => {
      settings.linkedEnvironmentsEnabled = true;
    });
    const linked = startMachine(app.baseUrl ?? "", "Laptop", { linkedEnvironmentsEnabled: true });
    try {
      const { host, token } = await linked.ready;
      const link = await runPromise(
        Effect.scoped(
          Effect.flatMap(personClient(app.baseUrl ?? "", HUB_HOME), (client) =>
            client[WS_METHODS.peerLinksLink]({
              url: host,
              pairingCode: token,
              access: "read-only",
              expectedLabel: "Laptop",
            }),
          ),
        ),
      );
      try {
        await t3.open("/");
        await expectGroupSwitch(screen, browser);
      } finally {
        await runPromise(
          Effect.scoped(
            Effect.flatMap(personClient(app.baseUrl ?? "", HUB_HOME), (client) =>
              client[WS_METHODS.peerLinksUnlink]({ environmentId: link.environmentId }),
            ),
          ),
        );
      }
    } finally {
      await linked.stop();
      await restore();
    }
  },
);

const repo = { ".git/config": '[remote "origin"]\nurl = https://example.com/team/repo.git\n' };
const decodePairing = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.String })),
);
const shell = (home: string, host: string) =>
  runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* rpcClient(home, host);
        const first = yield* client["orchestration.subscribeShell"]({}).pipe(Stream.runHead);
        if (first._tag !== "Some" || first.value.kind !== "snapshot")
          throw Error("Missing thread snapshot");
        return first.value.snapshot.threads;
      }),
    ),
  );
const rows = (home: string, host: string) =>
  runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* rpcClient(home, host);
        const first = yield* client["scheduledTasks.subscribe"]({}).pipe(Stream.runHead);
        if (first._tag !== "Some") throw Error("Missing schedule snapshot");
        return first.value.tasks;
      }),
    ),
  );

test(
  "A disconnect before cleanup leaves the edited destination schedule intact",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const origin = app.baseUrl ?? "";
    const source = await t3.project("Source", repo);
    const restore = await editSettings((settings) => {
      settings.linkedEnvironmentsEnabled = true;
    });
    const second = startMachine(origin, "Schedule laptop", { linkedEnvironmentsEnabled: true });
    try {
      const { host, token } = await second.ready;
      const remote = makeState(second.home);
      const target = await remote.state.project("Arrival", repo);
      await runPromise(run("git", ["fetch", "-u", source, "+main:main"], { cwd: target }));
      const link = await runPromise(
        Effect.scoped(
          Effect.flatMap(personClient(origin, HUB_HOME), (c) =>
            c["peerLinks.link"]({
              url: host,
              pairingCode: token,
              access: "full-access",
              expectedLabel: "Schedule laptop",
            }),
          ),
        ),
      );
      try {
        const thread = await t3.thread({
          project: source,
          title: "Review invoices",
          messages: ["Start"],
          model: "multi-turn",
        });
        const threads = await shell(HUB_HOME, origin);
        const projectId = threads.find((t) => t.id === thread.threadId)?.projectId;
        if (!projectId) throw Error("Missing source project");
        const input = {
          title: "Review overdue invoices",
          prompt: "Review the invoices",
          enabled: true,
          schedule: { type: "interval", everyMs: 86400000 },
          projectId,
          threadId: ThreadId.make(thread.threadId),
          threadMode: "continue",
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("devReplay"), model: "multi-turn" },
          runtimeMode: "full-access",
          interactionMode: "default",
        } as const;
        const original = await runPromise(
          Effect.scoped(
            Effect.flatMap(rpcClient(HUB_HOME, origin), (c) => c["scheduledTasks.upsert"](input)),
          ),
        );
        const pair = await runPromise(remote.cli(["auth", "pairing", "create", "--json"]));
        await addMachine(t3, screen, {
          ...second,
          ready: Promise.resolve({
            host,
            token: (await runPromise(decodePairing(pair.stdout))).credential,
          }),
        });
        await t3.open(thread);
        await screen.getByRole("button", "Thread actions for Review invoices").tap();
        await screen.getByRole("menuitem", "Continue on another machine…").tap();
        await expect(screen.getByRole("button", /^Move to /)).toBeVisible({ timeout: 15000 });
        await screen.getByRole("button", /^Move to /).tap();
        await expect
          .poll(
            async () => (await shell(second.home, host)).some((t) => t.title === "Review invoices"),
            { timeout: 35000 },
          )
          .toBe(true);
        await t3.open("/needs");
        const recreate = screen.getByRole("button", /Recreate on/);
        await expect(recreate).toBeVisible({ timeout: 20000 });
        // Let the copy commit on the second server, then close the source socket before cleanup.
        await browser.evaluate(() => {
          const send = WebSocket.prototype.send;
          WebSocket.prototype.send = function (data) {
            if (typeof data === "string" && data.includes('"scheduledTasks.delete"')) {
              WebSocket.prototype.send = send;
              document.body.dataset.interrupted = "yes";
              this.close(4000, "Test disconnect before cleanup");
              return;
            }
            return send.call(this, data);
          };
          return true;
        });
        await recreate.tap();
        await expect
          .poll(() => browser.evaluate(() => document.body.dataset.interrupted ?? null), {
            timeout: 18000,
          })
          .toBe("yes");
        const copies = await rows(second.home, host);
        expect(copies.length).toBe(1);
        expect((await rows(HUB_HOME, origin)).some((task) => task.id === original.task.id)).toBe(
          true,
        );
        const copy = copies[0];
        if (!copy || !copy.threadId) throw Error("Missing destination task");
        const edit = {
          ...input,
          id: copy.id,
          threadId: copy.threadId,
          projectId: copy.projectId,
          prompt: "Keep these revised instructions",
          enabled: false,
        };
        await runPromise(
          Effect.scoped(
            Effect.flatMap(rpcClient(second.home, host), (c) => c["scheduledTasks.upsert"](edit)),
          ),
        );
        await t3.open("/needs");
        const review = screen.getByRole("button", "Review schedule");
        await expect(review).toBeVisible({ timeout: 25000 });
        await expect(screen.getByText(/Paused on Schedule laptop/)).toBeVisible();
        await app.screenshot("reconnected");
        await review.tap();
        await expect(browser.locator("textarea")).toHaveValue("Keep these revised instructions", {
          timeout: 15000,
        });
        await t3.open("/needs");
        await screen.getByRole("button", "Delete old copy").tap();
        await expect
          .poll(async () =>
            (await rows(HUB_HOME, origin)).some((task) => task.id === original.task.id),
          )
          .toBe(false);
        const final = await rows(second.home, host);
        expect(final.length).toBe(1);
        expect(final[0]?.id).toBe(copy.id);
        expect(final[0]?.enabled).toBe(false);
        expect(final[0]?.prompt).toBe(edit.prompt);
      } finally {
        await runPromise(
          Effect.scoped(
            Effect.flatMap(personClient(origin, HUB_HOME), (client) =>
              client[WS_METHODS.peerLinksUnlink]({ environmentId: link.environmentId }),
            ),
          ),
        );
      }
    } finally {
      await second.stop();
      await restore();
    }
  },
);
