// Banneret Hub: what the desktop app does while it uses a server it did not start. One value,
// one transition function. Held in memory only; a restart of the app starts over.

// States and transitions are in docs/hub/map/desktop-service-cli.md. The one rule here: offer
// only after the home has stayed free long enough that no restart could still take it.

/** What the ownership lock and the recorded owner say about this home right now. */
export type HomeObservation<Target> =
  /** No server holds the home. */
  | { readonly _tag: "Free" }
  /** A server holds it and does not answer yet: starting, migrating or stopping. */
  | { readonly _tag: "Held" }
  | { readonly _tag: "Answering"; readonly target: Target };

/** Times are milliseconds on the clock the caller passes in. */
export type Watch =
  | { readonly _tag: "Connected" }
  | {
      readonly _tag: "Disconnected";
      /** Since when every poll found the home free. Undefined while a server holds it. */
      readonly freeSince: number | undefined;
      /** No offer before this: set by a choice, and by an offer itself. */
      readonly quietUntil: number;
    };

export const WATCH_POLL_MS = 1_000;
/**
 * How long the home must stay free before the choices appear. Longer than a restart leaves it
 * free: systemd and launchd wait 5 s before they start a service again.
 */
export const FREE_BEFORE_OFFER_MS = 8_000;
/** A started service may need to migrate its database before it takes the home. */
export const AFTER_START_MS = 60_000;
export const KEEP_WAITING_MS = 300_000;

export const connected: Watch = { _tag: "Connected" };

const disconnected = (freeSince: number | undefined, quietUntil: number): Watch => ({
  _tag: "Disconnected",
  freeSince,
  quietUntil,
});

export type WatchAction = "none" | "connect" | "disconnect" | "offer";

export const observe = <Target>(
  watch: Watch,
  observation: HomeObservation<Target>,
  now: number,
): { readonly watch: Watch; readonly action: WatchAction } => {
  if (observation._tag === "Answering") {
    return { watch: connected, action: watch._tag === "Connected" ? "none" : "connect" };
  }
  const free = observation._tag === "Free";
  if (watch._tag === "Connected") {
    return { watch: disconnected(free ? now : undefined, 0), action: "disconnect" };
  }
  // Only a free home gets the choices: with a server holding it, neither could do anything.
  if (!free) return { watch: disconnected(undefined, watch.quietUntil), action: "none" };
  const freeSince = watch.freeSince ?? now;
  if (now - freeSince >= FREE_BEFORE_OFFER_MS && now >= watch.quietUntil) {
    // Offered again later if the person leaves it open or waits.
    return { watch: disconnected(freeSince, now + KEEP_WAITING_MS), action: "offer" };
  }
  return { watch: disconnected(freeSince, watch.quietUntil), action: "none" };
};

export type OfferChoice = "start-service" | "run-in-app" | "keep-waiting";

/** The watch once a choice has been carried out. A server that came back keeps it connected. */
export const afterChoice = (watch: Watch, choice: OfferChoice, now: number): Watch => {
  if (watch._tag === "Connected") return watch;
  const wait = choice === "start-service" ? AFTER_START_MS : KEEP_WAITING_MS;
  return disconnected(undefined, now + wait);
};
