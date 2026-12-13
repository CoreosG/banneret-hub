// oxlint-disable effecttsgo/global-date -- Names its company per attempt.
// In a company workspace the thread list starts right under the company's rows: no empty band
// between the last nav row (such as a pinned "general") and Search.
import { expect } from "e2e";

import { test, WEB } from "./hub.ts";
import { joinCompany } from "./support.ts";

test(
  "company sidebar leaves no gap between the last company row and Search",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("company-gap");
    // Named per attempt: a retry joins another relay beside the first.
    const company = `Gap Company ${Date.now().toString(36)}`;
    const relay = await joinCompany(app.baseUrl ?? "", { displayName: company });
    try {
      await t3.open();
      await screen.getByRole("button", "Switch workspace").tap();
      await screen.getByRole("menuitemradio", new RegExp(`^${company}`)).tap();
      // One pinned chat: the case that left the gap.
      await screen.getByRole("button", "All chats").tap();
      const pin = screen.getByRole("button", "Pin #general");
      await pin.hover();
      await pin.tap();
      const companyRows = browser.locator("[data-banneret-company]");
      await expect(companyRows.getByText("general", { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      const search = screen.getByRole("combobox", "Search threads");
      await expect(search).toBeVisible();
      const gap = await browser.evaluate(() => {
        const rows = document.querySelectorAll(
          "[data-banneret-company] [data-slot=sidebar-menu-button]",
        );
        const last = rows[rows.length - 1]?.getBoundingClientRect();
        const below = document
          .querySelector('[aria-label="Search threads"]')
          ?.getBoundingClientRect();
        return last && below ? below.top - last.bottom : null;
      });
      expect(gap).not.toBeNull();
      expect(gap!).toBeLessThan(24);
    } finally {
      await relay.close();
    }
  },
);
