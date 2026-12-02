// Two states: fitted (every room fits; resize and a changed team refit) and manual (the person zoomed
// or panned; only Fit leaves it, because a refit on each team change would undo the zoom). Zooming back
// out to the fit returns to fitted.
export type Camera =
  | { readonly mode: "fitted" }
  | {
      readonly mode: "manual";
      readonly zoom: number;
      readonly columns: number;
      readonly pan: { readonly x: number; readonly y: number };
    };
export const FITTED: Camera = { mode: "fitted" };
/** Most a person can zoom in beyond the fit. */
const MAX_ZOOM_IN = 6;
export const ZOOM_STEP = 1.25;

type Fit = { zoom: number; columns: number };
type Origin = { x: number; y: number };

/** The camera after zooming by `factor` around `focus` (a point of the stage, in CSS pixels). */
export function zoomed(
  camera: Camera,
  factor: number,
  fit: Fit,
  origin: Origin,
  focus: { x: number; y: number },
  margin: { x: number; y: number },
  current: number,
): Camera {
  const next = Math.min(fit.zoom * MAX_ZOOM_IN, Math.max(fit.zoom, current * factor));
  if (next <= fit.zoom * 1.001) return FITTED;
  // Keep the point under `focus` where it is.
  const columns = camera.mode === "manual" ? camera.columns : fit.columns;
  const ratio = next / current;
  return {
    mode: "manual",
    zoom: next,
    columns,
    pan: {
      x: focus.x - (focus.x - origin.x) * ratio - margin.x,
      y: focus.y - (focus.y - origin.y) * ratio - margin.y,
    },
  };
}

/** `pan` kept so that the content never leaves more than the margin of empty stage on a side. */
export function clampPan(
  pan: { x: number; y: number },
  content: { width: number; height: number },
  stage: { width: number; height: number },
  margin: { x: number; y: number },
) {
  const clamp = (value: number, size: number, room: number) =>
    size <= room ? 0 : Math.min(0, Math.max(room - size, value));
  return {
    x: clamp(pan.x, content.width, stage.width - 2 * margin.x),
    y: clamp(pan.y, content.height, stage.height - 2 * margin.y),
  };
}

export function intersects(
  box: { x: number; y: number; w: number; h: number },
  stage: { width: number; height: number },
) {
  return box.x + box.w > 0 && box.x < stage.width && box.y + box.h > 0 && box.y < stage.height;
}

export function pixelRatio(width: number, height: number, dpr: number) {
  return Math.min(dpr, 2, 4096 / Math.max(1, width, height));
}
