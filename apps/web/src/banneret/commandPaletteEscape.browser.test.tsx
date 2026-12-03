import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { dispatchCommandPalette, useCommandPaletteStore } from "../commandPaletteStore";
import { CommandPalette } from "../components/CommandPalette";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

it("steps back from file search and closes the command palette only on a fresh Escape", async () => {
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);

  await act(() => openCommandPalette({}));
  const palette = page.getByTestId("command-palette");
  await expect.element(palette).toHaveAttribute("data-palette-mode", "command");

  // Target the dialog directly so focus timing cannot change where Escape lands.
  const pressEscape = (repeat = false) =>
    act(() =>
      palette.element().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          repeat,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

  await act(() => {
    dispatchCommandPalette({
      _tag: "OpenChildSearch",
      mode: "files",
      context: { query: "", linkedThreadSearch: null },
    });
  });
  await expect.element(palette).toHaveAttribute("data-palette-mode", "files");

  await pressEscape();
  await expect.element(palette).toHaveAttribute("data-palette-mode", "command");

  await pressEscape(true);
  expect(useCommandPaletteStore.getState().open).toBe(true);
  await expect.element(palette).toHaveAttribute("data-palette-mode", "command");

  await pressEscape();
  await expect.element(palette).not.toBeInTheDocument();
});
