import { expect, it } from "vite-plus/test";
import { feedbackDraftUrl } from "./workflowFeedback.logic";

const draft = { title: "Explain retries", body: "Show the reason." };

it("opens the product's issues page, a company's address, or nothing", () => {
  const shipped = new URL(feedbackDraftUrl(undefined, draft)!);
  expect(shipped.origin + shipped.pathname).toBe(
    "https://github.com/CoreosG/banneret-hub/issues/new",
  );
  const company = new URL(feedbackDraftUrl("https://example.test/report?team=a", draft)!);
  expect(company.origin + company.pathname).toBe("https://example.test/report");
  expect(Object.fromEntries(company.searchParams)).toEqual({ team: "a", ...draft });
  expect(feedbackDraftUrl("", draft)).toBeNull();
});
