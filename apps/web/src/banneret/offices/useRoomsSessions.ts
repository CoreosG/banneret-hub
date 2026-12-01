import type { OfficeRoomPage } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import type { RelayTarget } from "../enrolmentStore";
import { feedRpc } from "../relayFeedStore";

type Sessions = OfficeRoomPage["sessions"];
type Rooms = ReadonlyMap<string, { revision: string | undefined; sessions: Sessions | null }>;
export type RoomRequest = { key: string; board: string | null; revision: string | undefined };

/**
 * Every room's agent sessions, loaded one room at a time. `null` is a room that could not be read,
 * `undefined` one not read yet. A room is read again when its file's revision changes.
 */
export function useRoomsSessions(
  { environmentId, relayOrigin }: RelayTarget,
  rooms: readonly RoomRequest[],
  enabled: boolean,
) {
  const [read, setRead] = useState<Rooms>(new Map());
  const wanted = rooms.filter((r) => {
    const entry = read.get(r.key);
    return !entry || entry.revision !== r.revision;
  });
  const next = wanted[0];
  const nextKey = next?.key;
  const nextBoard = next?.board ?? null;
  const nextRevision = next?.revision;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow each room file and its continuation pages, one room at a time
  useEffect(() => {
    if (!enabled || nextKey === undefined) return;
    let cancelled = false;
    async function load(room: RoomRequest) {
      const rows: Sessions[number][] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await feedRpc.room({ environmentId, relayOrigin }, room.board, cursor);
        if (cancelled) return;
        if (!page || (page.nextCursor && cursors.has(page.nextCursor))) {
          setRead((all) => new Map(all).set(room.key, { revision: room.revision, sessions: null }));
          return;
        }
        rows.push(...page.sessions);
        cursor = page.nextCursor ?? undefined;
        if (cursor) cursors.add(cursor);
      } while (cursor);
      setRead((all) => new Map(all).set(room.key, { revision: room.revision, sessions: rows }));
    }
    void load({ key: nextKey, board: nextBoard, revision: nextRevision });
    return () => {
      cancelled = true;
    };
  }, [enabled, nextKey, nextBoard, nextRevision, environmentId, relayOrigin]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expire stopped sessions even if the next snapshot is delayed
  useEffect(() => {
    if (!enabled) return;
    const expiresAt = (s: Sessions[number]) =>
      s.state === "stopped" ? Date.parse(s.since) + 3600000 : Infinity;
    let soonest = Infinity;
    for (const entry of read.values())
      for (const s of entry.sessions ?? []) soonest = Math.min(soonest, expiresAt(s));
    if (!Number.isFinite(soonest)) return;
    const timer = setTimeout(
      () => {
        const now = Date.now();
        setRead((all) => {
          const copy = new Map(all);
          for (const [key, entry] of all)
            if (entry.sessions)
              copy.set(key, {
                ...entry,
                sessions: entry.sessions.filter((s) => expiresAt(s) > now),
              });
          return copy;
        });
      },
      Math.max(0, soonest - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [read, enabled]);
  return {
    sessionsOf: (r: RoomRequest): Sessions | null | undefined => {
      const entry = read.get(r.key);
      return entry && entry.revision === r.revision ? entry.sessions : undefined;
    },
    retry: (key: string) =>
      setRead((all) => {
        const copy = new Map(all);
        copy.delete(key);
        return copy;
      }),
  };
}
