import { EnvironmentId } from "@t3tools/contracts";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, render } from "../../test/render";
import { useHeldProviderSend } from "./useHeldProviderSend";

function Composer({
  draft,
  catalogPending,
  submit,
}: {
  readonly draft: string;
  readonly catalogPending: boolean;
  readonly submit: () => void;
}) {
  const prompt = "Keep this draft.";
  const promptRef = useRef(prompt);
  const held = useHeldProviderSend(
    EnvironmentId.make("local"),
    draft,
    prompt,
    promptRef,
    true,
    catalogPending,
    catalogPending,
    undefined,
  );
  return (
    <>
      <button type="button" onClick={() => held.offer(true, submit)}>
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

it("drops a held send when the composer switches drafts, even with identical text", async () => {
  const submit = vi.fn();
  await using screen = await render(<Composer draft="first" catalogPending submit={submit} />);

  await screen.getByRole("button", { name: "Send" }).click();
  await expect.element(screen.getByText("Waiting for providers…", { exact: true })).toBeVisible();
  await screen.rerender(<Composer draft="second" catalogPending={false} submit={submit} />);

  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  expect(submit).not.toHaveBeenCalled();
});
