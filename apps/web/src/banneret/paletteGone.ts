import { isCommandPaletteOpen } from "../commandPaletteBus";

/**
 * Resolves once the palette has left the screen (about a second at most), so its focus return lands
 * before a dialog opened from it takes focus, not after.
 */
export function paletteGone(): Promise<void> {
  return new Promise((resolve) => {
    let frames = 0;
    const check = () => {
      if (!isCommandPaletteOpen() || frames++ > 60) resolve();
      else requestAnimationFrame(check);
    };
    check();
  });
}
