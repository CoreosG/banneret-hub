import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProviderDriverKind, ThreadId } from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, render } from "../../test/render";
import { composerTargetKey, DraftId, useComposerDraftStore } from "../composerDraftStore";
import { NO_PROVIDER_MODEL_SELECTION } from "../providerInstances";
import type { ChatComposerProps } from "../components/chat/ChatComposer";
import {
  addPreparingComposerImages,
  joinPreparedImagesToDraft,
  removePreparingComposerImages,
} from "../components/chat/preparingComposerImages";
import { toastManager } from "../components/ui/toast";
import { appendInlineContextReference } from "../lib/composerContextReferences";
import { imageContextReference } from "../lib/composerContextRecords";
import { keepBrowserStorage } from "./test/browserStorage";
import { useHeldProviderSend, type HeldComposerSnapshot } from "./useHeldProviderSend";

vi.mock(import("../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  readEnvironmentScope: () => true,
}));

function Composer({
  draft,
  catalogPending,
  environmentUnavailable = null,
  inlineBlockReason,
  submit,
}: {
  readonly draft: string;
  readonly inlineBlockReason?: string;
  readonly catalogPending: boolean;
  readonly environmentUnavailable?: ChatComposerProps["environmentUnavailable"];
  readonly submit: ChatComposerProps["onSend"];
}) {
  const form = useRef<HTMLFormElement>(null);
  const environmentId = EnvironmentId.make("local");
  const composerRef = {
    current: {
      getSendContext: (): HeldComposerSnapshot["sendContext"] => ({
        prompt:
          useComposerDraftStore.getState().getComposerDraft(DraftId.make(draft))?.prompt ??
          "Keep this draft.",
        answeringPendingUserInput: false,
        shownPendingApprovalIds: [],
        images: [],
        files: [],
        terminalContexts: [],
        previewAnnotations: [],
        reviewComments: [],
        threadContexts: [],
        environmentContexts: [],
        selectedPromptEffort: null,
        selectedModelSelection: NO_PROVIDER_MODEL_SELECTION,
        multipleModelSelections: null,
        providerAvailable: !catalogPending,
        selectedProvider: ProviderDriverKind.make("codex"),
        selectedModel: NO_PROVIDER_MODEL_SELECTION.model,
        selectedProviderModels: [],
      }),
    },
  };
  const held = useHeldProviderSend(
    {
      environmentId,
      routeThreadRef: scopeThreadRef(environmentId, ThreadId.make(draft)),
      routeKind: "draft",
      composerDraftTarget: DraftId.make(draft),
      environmentUnavailable,
      providerCatalogKnown: !catalogPending,
      composerRef,
      multipleModelSelections: null,
      activeThreadModelSelection: null,
      activeProjectDefaultModelSelection: null,
      activeProjectId: null,
      runtimeMode: "full-access",
      gitCwd: null,
      settings: DEFAULT_UNIFIED_SETTINGS,
      keepFullHistory: false,
      phase: "ready",
      canSteer: false,
      canResume: false,
      editingQueuedAttachments: null,
      onSend: submit,
      onResume() {},
    },
    "granted",
    form,
    {
      submissionTarget: "provider-turn",
      attachmentDraftTarget: DraftId.make(draft),
      noProviderAvailable: catalogPending,
      sendDisabledReason: inlineBlockReason ?? null,
      inlineBlockReason,
      attachmentBlockReason: null,
      pendingAction: null,
    },
  );
  return (
    <form ref={form}>
      {inlineBlockReason && <p role="status">{inlineBlockReason}</p>}
      <button type="button" onClick={() => held.offerIfBlocked("foreground", undefined, () => {})}>
        Send
      </button>
      {held.banners([]).map((banner) => (
        <div key={banner.id}>{banner.title}</div>
      ))}
    </form>
  );
}

it("does not keep an extra account warning after the workspace login is restored", async () => {
  const submit = vi.fn();
  const props = { draft: "account-hold", catalogPending: false, submit };
  await using screen = await render(<Composer {...props} inlineBlockReason="Choose an account" />);
  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Choose an account");
  await screen.rerender(<Composer {...props} />);
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  expect(submit).not.toHaveBeenCalled();
});

it("includes an image that finishes preparing during a held send", async () => {
  using _storage = keepBrowserStorage();
  const target = DraftId.make("preparing-image");
  const targetKey = composerTargetKey(target);
  const drafts = useComposerDraftStore.getState();
  const file = new File(["image"], "screenshot.png", { type: "image/png" });
  const image = {
    type: "image" as const,
    id: "submitted-image",
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    previewUrl: URL.createObjectURL(file),
    file,
  };
  const imageIds = new Set([image.id]);
  const prompt = appendInlineContextReference("Keep this draft.", imageContextReference(image));
  const submit = vi.fn<ChatComposerProps["onSend"]>((_, __, ___, ____, snapshot) => {
    snapshot?.held.enterSend(null);
  });
  using _cleanup = {
    [Symbol.dispose]() {
      removePreparingComposerImages(targetKey, imageIds, { cancelSubmission: true });
      drafts.clearComposerContent(target);
      URL.revokeObjectURL(image.previewUrl);
    },
  };
  addPreparingComposerImages(targetKey, [{ ...image, hidden: false }]);
  await using screen = await render(<Composer draft={target} catalogPending submit={submit} />);
  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByText("Waiting for providers…", { exact: true })).toBeVisible();

  joinPreparedImagesToDraft(() => drafts.addImages(target, [image]));
  removePreparingComposerImages(targetKey, imageIds);
  joinPreparedImagesToDraft(() => drafts.setPrompt(target, prompt));
  await screen.rerender(<Composer draft={target} catalogPending={false} submit={submit} />);

  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit.mock.calls[0]?.[4]).toMatchObject({
    prompt,
    sendContext: { images: [image], prompt },
  });
});

it("expires a stalled send and ignores a late catalog", async () => {
  const submit = vi.fn();
  await using screen = await render(<Composer draft="first" catalogPending submit={submit} />);
  {
    using _timers = fakeTimers();
    await screen.getByRole("button", { name: "Send" }).click();
    await vi.advanceTimersByTimeAsync(10_000);
  }

  await expect
    .element(
      screen.getByText(
        "Providers took too long to load. Send again when providers are available.",
        { exact: true },
      ),
    )
    .toBeVisible();
  await screen.rerender(<Composer draft="first" catalogPending={false} submit={submit} />);
  expect(submit).not.toHaveBeenCalled();
});

it("drops a held send when the composer switches drafts, even with identical text", async () => {
  using notice = vi.spyOn(toastManager, "add");
  const submit = vi.fn();
  await using screen = await render(<Composer draft="first" catalogPending submit={submit} />);

  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByText("Waiting for providers…", { exact: true })).toBeVisible();
  await screen.rerender(<Composer draft="second" catalogPending={false} submit={submit} />);

  expect(notice).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Not sent — the target machine changed" }),
  );
  expect(submit).not.toHaveBeenCalled();
});
