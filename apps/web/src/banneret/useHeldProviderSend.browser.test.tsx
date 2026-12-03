import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProviderDriverKind, ThreadId } from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, render } from "../../test/render";
import { DraftId } from "../composerDraftStore";
import { NO_PROVIDER_MODEL_SELECTION } from "../providerInstances";
import type { ChatComposerProps } from "../components/chat/ChatComposer";
import { toastManager } from "../components/ui/toast";
import { useHeldProviderSend, type HeldComposerSnapshot } from "./useHeldProviderSend";

vi.mock(import("../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  readEnvironmentScope: () => true,
}));

function Composer({
  draft,
  catalogPending,
  environmentUnavailable = null,
  submit,
}: {
  readonly draft: string;
  readonly catalogPending: boolean;
  readonly environmentUnavailable?: ChatComposerProps["environmentUnavailable"];
  readonly submit: ChatComposerProps["onSend"];
}) {
  const form = useRef<HTMLFormElement>(null);
  const environmentId = EnvironmentId.make("local");
  const composerRef = {
    current: {
      getSendContext: (): HeldComposerSnapshot["sendContext"] => ({
        prompt: "Keep this draft.",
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
      sendDisabledReason: null,
      attachmentBlockReason: null,
      pendingAction: null,
    },
  );
  return (
    <form ref={form}>
      <button type="button" onClick={() => held.offerIfBlocked("foreground", undefined, () => {})}>
        Send
      </button>
      {held.banners([]).map((banner) => (
        <div key={banner.id}>{banner.title}</div>
      ))}
    </form>
  );
}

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
