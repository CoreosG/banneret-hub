// Machines in the sidebar and the New thread picker: one "No project · <machine>" group per
// machine, never a folder path, no group for a machine with no such chat; the picker offers
// "Group by machine" once another machine is added or only linked, and Alt+G toggles it.
import { WS_METHODS } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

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
