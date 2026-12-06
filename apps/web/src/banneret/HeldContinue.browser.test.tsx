import appCss from "../index.css?inline";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import {
  HeldMessageCard,
  heldContinueRpc,
  messageDigest,
  ThreadHeldContinue,
} from "./HeldContinue";
import { expectUnclipped, forEachViewport } from "./test/viewports";

const environmentId = EnvironmentId.make("desk");
const threadId = ThreadId.make("t1");
const long = Array.from({ length: 60 }, (_, n) => `Step ${n}: carry on with the retry work.`).join(
  "\n",
);
const held = { threadId, title: "Notes", prompt: long };

it("shows the whole held message as quoted text in a scrollable box, and sends the digest of it", async () => {
  using sent = vi
    .spyOn(heldContinueRpc, "continueThread")
    .mockResolvedValueOnce({ message: "The message changed since you read it." })
    .mockResolvedValue({ sent: true });
  await using view = await render(
    <>
      <style>{appCss}</style>
      <HeldMessageCard environmentId={environmentId} held={held} />
    </>,
  );
  const quote = page.getByLabelText("The held message");
  await expect.element(quote).toBeVisible();
  const box = quote.element();
  expect(box.textContent).toContain("Step 59: carry on with the retry work.");
  // Long text scrolls inside its box; the box does not grow with it.
  expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
  expect(box.tagName).toBe("BLOCKQUOTE");
  await expect.element(view.getByText(/the agent asks before it uses tools/)).toBeVisible();
  expect(sent).not.toHaveBeenCalled();

  const digest = await messageDigest(long);
  expect(digest).toMatch(/^[0-9a-f]{64}$/);
  await userEvent.click(page.getByRole("button", { name: "Continue" }));
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("The message changed since you read it.");
  await userEvent.click(page.getByRole("button", { name: "Continue" }));
  await expect.element(page.getByRole("button", { name: "Sent" })).toBeDisabled();
  expect(sent.mock.calls).toEqual([
    [environmentId, threadId, digest],
    [environmentId, threadId, digest],
  ]);
});

it("digests text the way the Hub does: SHA-256 of its UTF-8", async () => {
  expect(await messageDigest("abc")).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  expect(await messageDigest("é")).toBe(
    "4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c",
  );
});

it("offers the held message in its thread after the dialog is gone, and not once it is sent", async () => {
  const read = vi.spyOn(heldContinueRpc, "read").mockResolvedValue(held);
  using send = vi.spyOn(heldContinueRpc, "continueThread").mockResolvedValue({ sent: true });
  using _read = read;
  await using _view = await render(
    <>
      <style>{appCss}</style>
      <ThreadHeldContinue environmentId={environmentId} threadId={threadId} />
    </>,
  );
  await expect.element(page.getByLabelText("The held message")).toBeVisible();
  expect(read).toHaveBeenCalledWith(environmentId, threadId);
  await userEvent.click(page.getByRole("button", { name: "Continue" }));
  await expect.element(page.getByLabelText("The held message")).not.toBeInTheDocument();
  expect(send).toHaveBeenCalledTimes(1);
});

it("shows nothing in a thread with no held message", async () => {
  using _read = vi.spyOn(heldContinueRpc, "read").mockResolvedValue(null);
  await using view = await render(
    <ThreadHeldContinue environmentId={environmentId} threadId={threadId} />,
  );
  await vi.waitFor(() => expect(heldContinueRpc.read).toHaveBeenCalled());
  expect(view.container.textContent).toBe("");
});

forEachViewport("The held message card", async (at) => {
  using _read = vi.spyOn(heldContinueRpc, "read").mockResolvedValue(held);
  await using _view = await render(
    <div style={{ width: "min(40rem, 100vw)", padding: "1rem" }}>
      <style>{appCss}</style>
      <ThreadHeldContinue environmentId={environmentId} threadId={threadId} />
    </div>,
  );
  await expect.element(page.getByLabelText("The held message")).toBeVisible();
  expectUnclipped(page.getByLabelText("The held message").element(), "message");
  expectUnclipped(page.getByRole("button", { name: "Continue" }).element(), "Continue");
  await at.screenshot();
});
