import { EnvironmentId } from "@t3tools/contracts";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, render } from "../../test/render";
import { DraftId } from "../composerDraftStore";
import type { ChatComposerProps } from "../components/chat/ChatComposer";
import { useHeldProviderSend } from "./useHeldProviderSend";

function Composer({
  draft,
  catalogPending,
  environmentUnavailable = null,
  canOperateThread = true,
  submit,
}: {
  readonly draft: string;
  readonly catalogPending: boolean;
  readonly environmentUnavailable?: ChatComposerProps["environmentUnavailable"];
  readonly canOperateThread?: boolean;
  readonly submit: () => void;
}) {
  const prompt = "Keep this draft.";
  const promptRef = useRef(prompt);
  const submitRef = useRef(submit);
  const held = useHeldProviderSend(
    {
      canOperateThread,
      environmentId: EnvironmentId.make("local"),
      composerDraftTarget: DraftId.make(draft),
      environmentUnavailable,
      pendingApprovals: [],
      promptRef,
      providerCatalogKnown: !catalogPending,
    },
    prompt,
    {
      submissionTarget: "provider-turn",
      noProviderAvailable: catalogPending,
      sendDisabledReason: null,
      attachmentBlockReason: null,
      hasContentOrResume: true,
    },
  );
  return (
    <>
      <button type="button" onClick={() => held.offerIfBlocked("foreground", undefined, submitRef)}>
        Send
      </button>
      {held.banners([]).map((banner) => (
        <div key={banner.id}>{banner.title}</div>
      ))}
    </>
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

it("waits for the environment even when the catalog is cached and access is still loading", async () => {
  const submit = vi.fn();
  await using screen = await render(
    <Composer
      draft="first"
      catalogPending={false}
      canOperateThread={false}
      environmentUnavailable={{
        label: "Local",
        connection: { phase: "connecting", error: null, traceId: null },
      }}
      submit={submit}
    />,
  );
  await screen.getByRole("button", { name: "Send" }).click();
  await expect
    .element(screen.getByText("Waiting for the environment to connect", { exact: true }))
    .toBeVisible();
  expect(submit).not.toHaveBeenCalled();
  await screen.rerender(<Composer draft="first" catalogPending={false} submit={submit} />);
  expect(submit).toHaveBeenCalledOnce();
});

it("drops a held send when the composer switches drafts, even with identical text", async () => {
  const submit = vi.fn();
  await using screen = await render(<Composer draft="first" catalogPending submit={submit} />);

  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByText("Waiting for providers…", { exact: true })).toBeVisible();
  await screen.rerender(<Composer draft="second" catalogPending={false} submit={submit} />);

  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  expect(submit).not.toHaveBeenCalled();
});
