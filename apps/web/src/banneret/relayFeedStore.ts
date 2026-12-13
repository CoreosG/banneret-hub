// Banneret Hub: this client's copy of the relay feed for each environment and relay (one per
// Enterprise workspace joined on that environment). The server makes every relay call; the client follows the `banneretRelay.feed` stream (Today and Needs you refetched on a
// new revision; board, map, feed, graveyard and team ride on it) and reads older pages on request. A failed
// read keeps the last good copy, so screens show old data with its age rather than nothing.
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  BANNERET_RELAY_FEED_WS_METHODS,
  type BanneretFeedBoardRead,
  type BanneretFeedEntriesRead,
  type BanneretFeedEntry,
  type BanneretFeedEntryPageRead,
  type BanneretFeedMapRead,
  type BanneretFeedState,
  type BanneretGraveyardEntry,
  type BanneretGraveyardPageRead,
  type BanneretGraveyardRead,
  type BanneretFeedNeedsItem,
  type BanneretFeedNeedsRead,
  type BanneretFeedProblem,
  type BanneretFeedToday,
  type BanneretFeedTodayRead,
  type BanneretTeamRead,
} from "@t3tools/contracts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { create } from "zustand";

import { readRelayFeature } from "./featuresStore";
import { getClientSettings } from "../hooks/useSettings";
import { hasDesktopNotifications } from "../threadNotifications";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { type RelayTarget, relayKey } from "./enrolmentStore";

const todayCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-relay:today",
  tag: BANNERET_RELAY_FEED_WS_METHODS.today,
});
const needsCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-relay:needs",
  tag: BANNERET_RELAY_FEED_WS_METHODS.needs,
});
const retrySnapshotCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-relay:retry-snapshot",
  tag: BANNERET_RELAY_FEED_WS_METHODS.retrySnapshot,
});
const feedPageCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-relay:feed-page",
  tag: BANNERET_RELAY_FEED_WS_METHODS.feedPage,
});
const graveyardPageCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-relay:graveyard-page",
  tag: BANNERET_RELAY_FEED_WS_METHODS.graveyardPage,
});
const roomCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-team:room",
  tag: BANNERET_RELAY_FEED_WS_METHODS.room,
});
const agentsCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:banneret-team:agents",
  tag: BANNERET_RELAY_FEED_WS_METHODS.agents,
});
const feedAtom = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:banneret-relay:feed",
  tag: BANNERET_RELAY_FEED_WS_METHODS.feed,
});

async function settled<T>(run: Promise<AtomCommandResult<T, unknown>>): Promise<T | null> {
  try {
    const result = await run;
    return result._tag === "Success" ? result.value : null;
  } catch {
    return null;
  }
}

/** Every call the feed makes; tests replace these. */
export const feedRpc = {
  agents: ({ environmentId, relayOrigin }: RelayTarget, cursor: string) =>
    settled(
      runAtomCommand(appAtomRegistry, agentsCommand, {
        environmentId,
        input: { relayOrigin, cursor },
      }),
    ),
  room: ({ environmentId, relayOrigin }: RelayTarget, board: string | null, cursor?: string) =>
    settled(
      runAtomCommand(appAtomRegistry, roomCommand, {
        environmentId,
        input: { relayOrigin, board, cursor },
      }),
    ),
  today: (
    { environmentId, relayOrigin }: RelayTarget,
    since: string | undefined,
  ): Promise<BanneretFeedTodayRead | null> =>
    settled(
      runAtomCommand(appAtomRegistry, todayCommand, {
        environmentId,
        input: since === undefined ? { relayOrigin } : { relayOrigin, since },
      }),
    ),
  needs: (
    { environmentId, relayOrigin }: RelayTarget,
    cursor?: string,
  ): Promise<BanneretFeedNeedsRead | null> =>
    settled(
      runAtomCommand(appAtomRegistry, needsCommand, {
        environmentId,
        input: cursor === undefined ? { relayOrigin } : { relayOrigin, cursor },
      }),
    ),
  retrySnapshot: ({ environmentId, relayOrigin }: RelayTarget) =>
    settled(
      runAtomCommand(appAtomRegistry, retrySnapshotCommand, {
        environmentId,
        input: { relayOrigin },
      }),
    ),
  feedPage: (
    { environmentId, relayOrigin }: RelayTarget,
    cursor: string,
  ): Promise<BanneretFeedEntryPageRead | null> =>
    settled(
      runAtomCommand(appAtomRegistry, feedPageCommand, {
        environmentId,
        input: { relayOrigin, cursor },
      }),
    ),
  graveyardPage: (
    { environmentId, relayOrigin }: RelayTarget,
    cursor: string,
  ): Promise<BanneretGraveyardPageRead | null> =>
    settled(
      runAtomCommand(appAtomRegistry, graveyardPageCommand, {
        environmentId,
        input: { relayOrigin, cursor },
      }),
    ),
  /** Calls `listener` with each feed state; returns the unsubscribe. */
  subscribe: (
    { environmentId, relayOrigin }: RelayTarget,
    listener: (event: BanneretFeedState) => void,
  ) =>
    appAtomRegistry.subscribe(
      feedAtom({ environmentId, input: { relayOrigin } }),
      (result) => {
        if (AsyncResult.isSuccess(result)) listener(result.value);
      },
      { immediate: true },
    ),
};

export type FeedProblem = BanneretFeedProblem;

/** Pages loaded past the snapshot file, oldest last; `nextCursor` null when nothing is older. */
export interface OlderPages<T> {
  readonly entries: ReadonlyArray<T>;
  readonly nextCursor: string | null;
}

export interface EnvironmentFeed {
  readonly approvalRequests?: boolean | undefined;
  /** Present while the relay advertises company personas. */
  readonly personas?: BanneretFeedState["personas"];
  readonly revision?: number;
  readonly snapshotRetryAt?: number | undefined;
  readonly approvalReceiptItems?: ReadonlyArray<BanneretFeedNeedsItem> | undefined;
  readonly disabledSections?: ReadonlyArray<string>;
  readonly boardChannels?: Readonly<Record<string, string | null>> | undefined;
  readonly chatFlags?: readonly string[] | undefined;
  readonly chatPinSuggestions?: readonly string[] | undefined;
  readonly chatRevision?: number | undefined;
  readonly joined: boolean;
  readonly live: boolean;
  readonly liveSince: string | null;
  /** False until the relay's capabilities have been read; sections then show until they are. */
  readonly workspacePlugins?: BanneretFeedState["workspacePlugins"];
  readonly pluginsStale?: BanneretFeedState["pluginsStale"];
  readonly dashboards?: BanneretFeedState["dashboards"];
  readonly leaseClocks?: BanneretFeedState["leaseClocks"];
  readonly leaseTakeover?: BanneretFeedState["leaseTakeover"];
  readonly feedbackUrl?: BanneretFeedState["feedbackUrl"];
  readonly pool?: BanneretFeedState["pool"];
  /** The workflow document's release reasons; absent means the shipped list. */
  readonly releaseReasons?: BanneretFeedState["releaseReasons"];
  readonly sectionsKnown: boolean;
  readonly sections: ReadonlyArray<string>;
  /** What Banneret does not own at this company; absent for a relay without `owners`. */
  readonly elsewhere?: BanneretFeedState["elsewhere"];
  /** From the last `needs.changed`; null until one arrives. */
  readonly needsCount: number | null;
  readonly today: BanneretFeedToday | null;
  readonly sinceVisit: boolean;
  readonly todayFetchedAt: string | null;
  readonly todayProblem: FeedProblem | null;
  readonly needs: ReadonlyArray<BanneretFeedNeedsItem> | null;
  readonly needsNextCursor: string | null;
  readonly needsFetchedAt: string | null;
  readonly needsProblem: FeedProblem | null;
  /** The board from the relay's snapshot; null when the relay offers none or it is not read yet. */
  readonly board: BanneretFeedBoardRead | null;
  /** The build map from the relay's snapshot; null when the relay offers none or it is not read yet. */
  readonly map: BanneretFeedMapRead | null;
  /** The feed file; null when the relay offers no feed section or it is not read yet. */
  readonly activity: BanneretFeedEntriesRead | null;
  readonly activityOlder: OlderPages<BanneretFeedEntry> | null;
  readonly activityOlderProblem: FeedProblem | null;
  /** The graveyard file; null when the feed section has no graveyard flag or it is not read yet. */
  readonly graveyard: BanneretGraveyardRead | null;
  readonly graveyardOlder: OlderPages<BanneretGraveyardEntry> | null;
  readonly graveyardOlderProblem: FeedProblem | null;
  /** The team file with each person's machines; null when the relay offers no team or it is not read yet. */
  readonly team: BanneretTeamRead | null;
  /** A read that failed without any answer from this environment. */
  readonly unreachable: boolean;
}

const EMPTY_FEED: EnvironmentFeed = {
  joined: false,
  live: false,
  liveSince: null,
  sectionsKnown: false,
  sections: [],
  needsCount: null,
  today: null,
  sinceVisit: false,
  todayFetchedAt: null,
  todayProblem: null,
  needs: null,
  needsNextCursor: null,
  needsFetchedAt: null,
  needsProblem: null,
  board: null,
  map: null,
  activity: null,
  activityOlder: null,
  activityOlderProblem: null,
  graveyard: null,
  graveyardOlder: null,
  graveyardOlderProblem: null,
  team: null,
  unreachable: false,
};

interface FeedState {
  /** By `relayKey`: one feed per environment and relay. */
  readonly feeds: Readonly<Record<string, EnvironmentFeed>>;
}

export const useRelayFeedStore = create<FeedState>(() => ({ feeds: {} }));

const update = (target: RelayTarget, patch: Partial<EnvironmentFeed>) =>
  useRelayFeedStore.setState((state) => ({
    feeds: {
      ...state.feeds,
      [relayKey(target)]: { ...(state.feeds[relayKey(target)] ?? EMPTY_FEED), ...patch },
    },
  }));

export function useEnvironmentFeed(target: RelayTarget | null): EnvironmentFeed {
  return useRelayFeedStore((state) =>
    target === null ? EMPTY_FEED : (state.feeds[relayKey(target)] ?? EMPTY_FEED),
  );
}

/** The relay's release reasons alone, for views that show reason labels. */
export function useReleaseReasons(target: RelayTarget | null): EnvironmentFeed["releaseReasons"] {
  return useRelayFeedStore((state) =>
    target === null ? undefined : state.feeds[relayKey(target)]?.releaseReasons,
  );
}

/** Each Enterprise workspace has its own relay. Only an explicit open moves its local cursor. */
function shippedSince(target: RelayTarget, open: boolean): string | undefined {
  const key = `banneret.today.visit.${relayKey(target)}`;
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null") as {
      opened?: unknown;
      since?: unknown;
    } | null;
    const opened = typeof saved?.opened === "number" ? saved.opened : undefined;
    const now = Date.now();
    const since =
      open && opened !== undefined && now - opened >= 30 * 60_000 ? opened : saved?.since;
    const cutoff =
      typeof since === "number" && Number.isFinite(new Date(since).getTime()) ? since : null;
    if (open) localStorage.setItem(key, JSON.stringify({ opened: now, since: cutoff }));
    return cutoff === null ? undefined : new Date(cutoff).toISOString();
  } catch {
    return undefined;
  }
}

export async function refreshToday(target: RelayTarget, visit = false) {
  if (!readRelayFeature(target.environmentId, target.relayOrigin, "today")) return;
  const since = shippedSince(target, visit);
  const read = await feedRpc.today(target, since);
  if (
    !readRelayFeature(target.environmentId, target.relayOrigin, "today") ||
    since !== shippedSince(target, false)
  )
    return;
  if (read === null) {
    update(target, { unreachable: true });
    return;
  }
  update(target, {
    joined: read.joined,
    unreachable: false,
    todayProblem: read.problem ?? null,
    ...(read.value === null
      ? {}
      : { today: read.value, sinceVisit: since !== undefined, todayFetchedAt: read.fetchedAt }),
  });
}

export async function retrySnapshot(target: RelayTarget) {
  const result = await feedRpc.retrySnapshot(target);
  if (result === null) return;
  update(target, {
    ...(result.refreshed && { unreachable: false }),
    ...(result.retryAt !== undefined && { snapshotRetryAt: result.retryAt }),
  });
}

/** Reads the first page of Needs you, replacing any pages loaded before. */
export async function refreshNeeds(target: RelayTarget, retry = false) {
  if (!readRelayFeature(target.environmentId, target.relayOrigin, "needsYou")) return;
  const before = useRelayFeedStore.getState().feeds[relayKey(target)];
  const read = await feedRpc.needs(target);
  const latest = useRelayFeedStore.getState().feeds[relayKey(target)];
  if (retry && latest?.needs !== before?.needs) return;
  if (!readRelayFeature(target.environmentId, target.relayOrigin, "needsYou")) return;
  if (read === null) {
    update(target, { unreachable: true });
    return;
  }
  update(target, {
    joined: read.joined,
    unreachable: false,
    needsProblem: read.problem ?? null,
    ...(read.value === null
      ? {}
      : {
          // A successful manual retry can precede the relay’s next count event.
          ...(retry &&
            !read.problem &&
            before?.revision === latest?.revision && { needsCount: null }),
          needs: read.value.items,
          needsNextCursor: read.value.nextCursor,
          needsFetchedAt: read.fetchedAt,
        }),
  });
}

export function retainApprovalReceipt(target: RelayTarget, item: BanneretFeedNeedsItem) {
  const feed = useRelayFeedStore.getState().feeds[relayKey(target)];
  if (!feed?.joined || !feed.approvalRequests) return;
  const items = feed.approvalReceiptItems ?? [];
  if (!items.some(({ id }) => id === item.id))
    update(target, { approvalReceiptItems: [...items, item] });
}

export function forgetApprovalReceipt(target: RelayTarget, id: string) {
  const items = useRelayFeedStore.getState().feeds[relayKey(target)]?.approvalReceiptItems;
  if (items?.some((item) => item.id === id))
    update(target, { approvalReceiptItems: items.filter((item) => item.id !== id) });
}

export async function refreshApprovalFeeds(target: RelayTarget) {
  await Promise.all([refreshToday(target), refreshNeeds(target)]);
}

export async function loadMoreNeeds(target: RelayTarget) {
  if (!readRelayFeature(target.environmentId, target.relayOrigin, "needsYou")) return;
  const current = useRelayFeedStore.getState().feeds[relayKey(target)];
  const cursor = current?.needsNextCursor ?? null;
  if (cursor === null) return;
  const read = await feedRpc.needs(target, cursor);
  if (read === null || read.value === null) {
    update(target, read === null ? { unreachable: true } : { needsProblem: read.problem ?? null });
    return;
  }
  const latest = useRelayFeedStore.getState().feeds[relayKey(target)];
  // A refetch meanwhile started the list again; this page belongs to the old one.
  if (latest?.needsNextCursor !== cursor) return;
  update(target, {
    needs: [...(latest.needs ?? []), ...read.value.items],
    needsNextCursor: read.value.nextCursor,
  });
}

type OlderKind = "activity" | "graveyard";

/** Where "Load older" continues: the last older page, or the snapshot file before any was loaded. */
export function olderCursor(feed: EnvironmentFeed, kind: OlderKind): string | null {
  const older = kind === "activity" ? feed.activityOlder : feed.graveyardOlder;
  if (older !== null) return older.nextCursor;
  const file = kind === "activity" ? feed.activity : feed.graveyard;
  return file?.value?.nextCursor ?? null;
}

/** The environment's feed when "Load older" still continues from `cursor`; else the list restarted. */
function stillAt(target: RelayTarget, kind: OlderKind, cursor: string) {
  const latest = useRelayFeedStore.getState().feeds[relayKey(target)];
  return latest !== undefined && olderCursor(latest, kind) === cursor ? latest : null;
}

const pageProblem = (read: { readonly problem?: FeedProblem | undefined } | null): FeedProblem =>
  read?.problem ?? {
    message: "This machine's Banneret Hub cannot be reached.",
    since: new Date().toISOString(),
  };

/** Reads the next older feed or graveyard page and appends it. */
export async function loadOlder(target: RelayTarget, kind: OlderKind) {
  if (!readRelayFeature(target.environmentId, target.relayOrigin, "feed")) return;
  const current = useRelayFeedStore.getState().feeds[relayKey(target)];
  const cursor = current === undefined ? null : olderCursor(current, kind);
  if (cursor === null) return;
  if (kind === "activity") {
    const read = await feedRpc.feedPage(target, cursor);
    const latest = stillAt(target, kind, cursor);
    if (latest === null) return;
    if (read?.value == null) {
      update(target, { activityOlderProblem: pageProblem(read) });
      return;
    }
    update(target, {
      activityOlder: {
        entries: [...(latest.activityOlder?.entries ?? []), ...read.value.entries],
        nextCursor: read.value.nextCursor,
      },
      activityOlderProblem: null,
    });
    return;
  }
  const read = await feedRpc.graveyardPage(target, cursor);
  const latest = stillAt(target, kind, cursor);
  if (latest === null) return;
  if (read?.value == null) {
    update(target, { graveyardOlderProblem: pageProblem(read) });
    return;
  }
  update(target, {
    graveyardOlder: {
      entries: [...(latest.graveyardOlder?.entries ?? []), ...read.value.entries],
      nextCursor: read.value.nextCursor,
    },
    graveyardOlderProblem: null,
  });
}

// The revision each watched environment's copies were read at.
const seenRevisions = new Map<string, number>();

function applyState(target: RelayTarget, state: BanneretFeedState) {
  if (
    state.joined &&
    state.chatNotice &&
    // A background watch only counts what waits; it never shows another workspace's chat.
    (watchers.get(relayKey(target))?.onScreen ?? 0) > 0 &&
    readRelayFeature(target.environmentId, target.relayOrigin, "teamChat") &&
    typeof window !== "undefined" &&
    window.desktopBridge &&
    hasDesktopNotifications(getClientSettings().notificationMode) &&
    typeof Notification !== "undefined" &&
    Notification.permission === "granted"
  ) {
    const { author, text, messageId } = state.chatNotice;
    try {
      const notification = new Notification(author, {
        body: text,
        tag: messageId,
        silent: true,
      });
      notification.onclick = () => {
        notification.close();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
      };
    } catch {
      /* OS presentation can be denied after permission was granted. */
    }
  }
  const before = useRelayFeedStore.getState().feeds[relayKey(target)];
  // Joining (or a new company), a list that went away, or a file that now holds the whole list:
  // older pages belong to the old list.
  const joinedNow = state.joined && before?.joined !== true;
  const dropActivity =
    joinedNow || !state.joined || state.feed === null || state.feed.value?.nextCursor === null;
  const dropGraveyard =
    joinedNow ||
    !state.joined ||
    state.graveyard === null ||
    state.graveyard.value?.nextCursor === null;
  update(target, {
    activity: state.feed,
    graveyard: state.graveyard,
    ...(dropActivity ? { activityOlder: null, activityOlderProblem: null } : {}),
    ...(dropGraveyard ? { graveyardOlder: null, graveyardOlderProblem: null } : {}),
    joined: state.joined,
    live: state.live,
    liveSince: state.since,
    approvalRequests: state.approvalRequests,
    personas:
      JSON.stringify(before?.personas) === JSON.stringify(state.personas)
        ? before?.personas
        : state.personas,
    revision: state.revision,
    unreachable: false,
    snapshotRetryAt: state.snapshotRetryAt,
    ...((!state.joined || !state.approvalRequests) && { approvalReceiptItems: undefined }),
    chatRevision: state.chatRevision,
    chatFlags: state.chatFlags,
    chatPinSuggestions: state.chatPinSuggestions,
    boardChannels: state.boardChannels,
    sectionsKnown: state.sectionsKnown,
    sections: state.sections,
    elsewhere: state.elsewhere,
    workspacePlugins: state.workspacePlugins,
    pluginsStale: state.pluginsStale,
    dashboards: state.dashboards,
    leaseClocks: state.leaseClocks,
    leaseTakeover: state.leaseTakeover,
    feedbackUrl: state.feedbackUrl,
    pool: state.pool,
    // The same array while the list is unchanged, so what reads only the reasons does not re-render.
    releaseReasons:
      JSON.stringify(before?.releaseReasons) === JSON.stringify(state.releaseReasons)
        ? before?.releaseReasons
        : state.releaseReasons,
    needsCount: state.needsCount,
    board: state.board,
    map: state.map,
    team: state.team,
  });
  const seen = seenRevisions.get(relayKey(target));
  seenRevisions.set(relayKey(target), state.revision);
  // Joining (or a new company), or a change since the copies were read: read them again.
  if (joinedNow || (seen !== undefined && seen !== state.revision)) {
    void refreshToday(target);
    void refreshNeeds(target);
  }
}

/** `onScreen` counts the watchers that show the feed, not those that only count what waits. */
const watchers = new Map<string, { count: number; onScreen: number; stop: () => void }>();

/**
 * Follows one environment's feed while anything shows it. The first watcher subscribes and reads
 * Today and Needs you; the last one to leave unsubscribes. A `background` watcher is a workspace
 * tab's count: the feed is read, but nothing of it is on screen.
 */
export function watchFeed(target: RelayTarget, { background = false } = {}): () => void {
  const key = relayKey(target);
  const existing = watchers.get(key);
  const entry = existing ?? { count: 0, onScreen: 0, stop: () => {} };
  entry.count += 1;
  if (!background) entry.onScreen += 1;
  if (existing === undefined) {
    watchers.set(key, entry);
    entry.stop = feedRpc.subscribe(target, (state) => applyState(target, state));
  }
  // Read again when it first comes on screen, as when nothing followed it in the background.
  if (existing === undefined || (!background && entry.onScreen === 1)) {
    void refreshToday(target);
    void refreshNeeds(target);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.count -= 1;
    if (!background) entry.onScreen -= 1;
    // Older pages and approval receipts belong to the screen that loaded them.
    if (!background && entry.onScreen === 0) {
      update(target, {
        approvalReceiptItems: undefined,
        activityOlder: null,
        activityOlderProblem: null,
        graveyardOlder: null,
        graveyardOlderProblem: null,
      });
    }
    if (entry.count === 0) {
      watchers.delete(key);
      seenRevisions.delete(key);
      entry.stop();
    }
  };
}
