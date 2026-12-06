// @effect-diagnostics globalDate:off -- Names its company per attempt.
// A person moving their own thread with the Move to… picker is never asked to approve it: moving a
// project thread to No project, or into another workspace on the same machine, shows no approval
// card and adds nothing to Needs you.
import { expect } from "e2e";

import { test, WEB } from "./hub.ts";
import { joinCompany, noProjectId } from "./support.ts";

type Fixtures = Parameters<Parameters<typeof test>[2]>[0];

/** Opens the Move to… picker from the thread menu, or with mod+alt+m, filters it and presses Enter. */
async function move(
  { screen, browser }: Pick<Fixtures, "screen" | "browser">,
  title: string,
  search: string,
  label: string,
  open: "menu" | "shortcut",
) {
  if (open === "menu") {
    await screen.getByRole("button", `Thread actions for ${title}`).tap();
    await screen.getByRole("menuitem", "Move to…").tap();
  } else {
    await browser.keyboard.press("Control+Alt+m");
  }
  const picker = screen.getByRole("dialog", "Move thread");
  await picker.getByPlaceholder(`Move “${title}” to…`).fill(search);
  // Enter moves to the highlighted row, so wait until the filter has put the destination there.
  await expect(browser.locator('[data-slot="command-item"][data-highlighted]')).toHaveAttribute(
    "aria-label",
    "No project",
  );
  await browser.keyboard.press("Enter");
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
    // A move never makes the machine's No project home; a person's machine has one from its first chat.
    await noProjectId(app.baseUrl ?? "");
    const project = await t3.project("moves");
    const loose = await t3.thread({ project, title: "Loosen me", messages: ["Hello"] });
    // Named per attempt: a retry joins another relay beside the first.
    const company = `Moves Company ${Date.now().toString(36)}`;
    const relay = await joinCompany(app.baseUrl ?? "", { displayName: company });
    try {
      await t3.open(loose);
      await move({ screen, browser }, "Loosen me", "No project", "Personal · No project", "menu");
      await expectNothingHeld({ browser, screen });

      // A project's own thread moves with its project; a No project chat moves on its own.
      await move({ screen, browser }, "Loosen me", company, `${company} · No project`, "shortcut");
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
