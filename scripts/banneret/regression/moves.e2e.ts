// @effect-diagnostics globalDate:off -- Names its company per attempt.
// A person moving their own thread is never asked to approve it: moving a project thread to
// No project, or into another workspace on the same machine, shows no approval card and adds
// nothing to Needs you.
import { expect } from "e2e";

import { test, WEB } from "./hub.ts";
import { joinCompany } from "./support.ts";

type Fixtures = Parameters<Parameters<typeof test>[2]>[0];

async function move(
  { screen }: Pick<Fixtures, "screen">,
  title: string,
  destination: string,
  label: string,
) {
  await screen.getByRole("button", `Thread actions for ${title}`).tap();
  await screen.getByRole("menuitem", "Move to…").tap();
  await screen.getByRole("menuitem", destination).tap();
  await screen.getByRole("button", { name: "Move", exact: true }).tap();
  await expect(screen.getByText(`Moved to ${label}`)).toBeVisible({ timeout: 30_000 });
}

async function expectNothingHeld({ browser, screen }: Pick<Fixtures, "browser" | "screen">) {
  expect(await browser.locator("[data-banneret-call-approval]").count()).toBe(0);
  expect(await browser.locator('[data-testid="needs-count"]').count()).toBe(0);
  await expect(screen.getByRole("button", "Held calls")).toBeHidden();
}

test(
  "moving a thread asks for no approval and adds nothing to Needs you",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("moves");
    const loose = await t3.thread({ project, title: "Loosen me", messages: ["Hello"] });
    // Named per attempt: a retry joins another relay beside the first.
    const company = `Moves Company ${Date.now().toString(36)}`;
    const relay = await joinCompany(app.baseUrl ?? "", { displayName: company });
    try {
      await t3.open(loose);
      await move({ screen }, "Loosen me", "No project, Scenario", "No project");
      await expectNothingHeld({ browser, screen });

      // A project's own thread moves with its project; a No project chat moves on its own.
      await move({ screen }, "Loosen me", `${company}, Scenario`, company);
      await expectNothingHeld({ browser, screen });
      await screen.getByRole("button", "Switch workspace").tap();
      await screen.getByRole("menuitemradio", new RegExp(`^${company}`)).tap();
      await expect(screen.getByRole("button", "Needs you")).toBeVisible({ timeout: 30_000 });
      await expectNothingHeld({ browser, screen });
    } finally {
      await relay.close();
    }
  },
);
