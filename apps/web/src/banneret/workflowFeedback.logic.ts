const PRODUCT_ISSUES_URL = "https://github.com/CoreosG/banneret-hub/issues/new";

/** Where a workflow review draft opens, or null when the company's `feedback.url` hides the button. */
export function feedbackDraftUrl(
  configured: string | undefined,
  draft: { readonly title: string; readonly body: string },
) {
  if (configured === "") return null;
  const url = new URL(configured ?? PRODUCT_ISSUES_URL);
  url.searchParams.set("title", draft.title);
  url.searchParams.set("body", draft.body);
  return url.href;
}
