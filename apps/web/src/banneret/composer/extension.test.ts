import { expect, it, vi } from "vite-plus/test";

import { composerSubmissionHandlers } from "./extension";

it("reconciles editor input before checking dictation and capturing the held send", () => {
  let prompt = "stale";
  const reconcile = vi.fn((options?: { readonly afterDictation?: boolean }) => {
    if (!options?.afterDictation) prompt = "editor input";
  });
  const blockedByDictation = vi.fn(() => {
    expect(prompt).toBe("editor input");
    return true;
  });
  const offerIfBlocked = vi.fn(() => {
    expect(prompt).toBe("transcribed input");
    return true;
  });
  const submission = composerSubmissionHandlers(
    { beforeSubmit: reconcile, beforeCommand: vi.fn() },
    { blockedByDictation, offerIfBlocked },
    { blocksSubmission: true, preparing: true },
  );
  const event = { preventDefault: vi.fn() };

  expect(submission.beforeSubmit(event, undefined, false)).toBe(true);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(blockedByDictation).toHaveBeenCalledWith(true, false);

  prompt = "transcribed input";
  expect(submission.beforeSubmit(undefined, { afterDictation: true }, false)).toBe(false);
  expect(submission.offerIfBlocked("foreground", undefined, vi.fn())).toBe(true);
  expect(blockedByDictation).toHaveBeenCalledOnce();
  expect(offerIfBlocked).toHaveBeenCalledOnce();
});
