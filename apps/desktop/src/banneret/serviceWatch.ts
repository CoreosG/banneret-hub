// Banneret Hub: what the desktop app does while it uses a server it did not start. One value,
// one transition function. Held in memory only; a restart of the app starts over.

/** What the ownership lock and the recorded owner say about this home right now. */
export type HomeObservation<Target> =
  /** No server holds the home. */
  | { readonly _tag: "Free" }
  /** A server holds it and does not answer yet: starting, migrating or stopping. */
  | { readonly _tag: "Held" }
  | { readonly _tag: "Answering"; readonly target: Target };

export type Watch =
  | { readonly _tag: "Connected" }
  | {
      readonly _tag: "Disconnected";
      /** Polls since the server stopped answering, or since the last choice. */
      readonly polls: number;
      readonly offerAt: number;
    };

export const WATCH_POLL_SECONDS = 2;
/** Long enough for a restart: systemd waits 5 s before it starts a service again. */
export const FIRST_OFFER_POLLS = 8;
/** A started service may need to migrate its database before it takes the home. */
export const AFTER_START_POLLS = 30;
export const KEEP_WAITING_POLLS = 150;

export const connected: Watch = { _tag: "Connected" };

const disconnected = (polls: number, offerAt: number): Watch => ({
  _tag: "Disconnected",
  polls,
  offerAt,
});

export type WatchAction = "none" | "connect" | "disconnect" | "offer";

export const observe = <Target>(
  watch: Watch,
  observation: HomeObservation<Target>,
): { readonly watch: Watch; readonly action: WatchAction } => {
  if (observation._tag === "Answering") {
    return { watch: connected, action: watch._tag === "Connected" ? "none" : "connect" };
  }
  if (watch._tag === "Connected") {
    return { watch: disconnected(0, FIRST_OFFER_POLLS), action: "disconnect" };
  }
  const polls = watch.polls + 1;
  // Only a free home gets the choices: with a server holding it, neither could do anything.
  if (observation._tag === "Free" && polls >= watch.offerAt) {
    // Offered again later if the person leaves it open or waits.
    return { watch: disconnected(polls, polls + KEEP_WAITING_POLLS), action: "offer" };
  }
  return { watch: disconnected(polls, watch.offerAt), action: "none" };
};

export type OfferChoice = "start-service" | "run-in-app" | "keep-waiting";

/** The watch once a choice has been carried out. A server that came back keeps it connected. */
export const afterChoice = (watch: Watch, choice: OfferChoice): Watch => {
  if (watch._tag === "Connected") return watch;
  return disconnected(0, choice === "start-service" ? AFTER_START_POLLS : KEEP_WAITING_POLLS);
};
