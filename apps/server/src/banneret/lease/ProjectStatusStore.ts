import { PendingProjectStatus, TaskLeaseRef } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const StoredStatus = Schema.Struct({
  ...PendingProjectStatus.fields,
  projectId: Schema.String,
  ref: TaskLeaseRef,
  reconcile: Schema.optionalKey(Schema.Literal(true)),
});
export type StoredStatus = typeof StoredStatus.Type;
const Row = Schema.fromJsonString(StoredStatus);
const encode = Schema.encodeSync(Row);
const decode = Schema.decodeUnknownOption(Row);

export const make = Effect.gen(function* () {
  const database = yield* Effect.serviceOption(SqlClient.SqlClient);
  const sql = Option.getOrUndefined(database);
  if (sql)
    yield* sql`CREATE TABLE IF NOT EXISTS banneret_project_status (
      origin TEXT NOT NULL, member TEXT NOT NULL, board TEXT NOT NULL, item TEXT NOT NULL,
      pending TEXT NOT NULL, PRIMARY KEY (origin, member, board, item)
    )`.pipe(Effect.orDie);
  const memory = new Map<string, StoredStatus>();
  const key = (origin: string, member: string, board: string, item: string) =>
    [origin, member, board, item].join("\0");
  return {
    list: Effect.fn("ProjectStatusStore.list")(function* (origin: string, member: string) {
      if (!sql) {
        const prefix = origin + "\0" + member + "\0";
        return [...memory.entries()].flatMap(([id, pending]) =>
          id.startsWith(prefix) ? [pending] : [],
        );
      }
      const rows = yield* sql<{ pending: string }>`
        SELECT pending FROM banneret_project_status WHERE origin = ${origin} AND member = ${member}
      `.pipe(Effect.orDie);
      return rows.flatMap(({ pending }) => {
        const row = decode(pending);
        return Option.isSome(row) ? [row.value] : [];
      });
    }),
    save: Effect.fn("ProjectStatusStore.save")(function* (
      origin: string,
      member: string,
      pending: StoredStatus,
    ) {
      const { boardId, itemId } = pending.projectBoard;
      if (!sql) {
        memory.set(key(origin, member, boardId, itemId), pending);
        return;
      }
      yield* sql`INSERT INTO banneret_project_status (origin, member, board, item, pending)
        VALUES (${origin}, ${member}, ${boardId}, ${itemId}, ${encode(pending)})
        ON CONFLICT(origin, member, board, item) DO UPDATE SET pending = excluded.pending
      `.pipe(Effect.orDie);
    }),
    clear: Effect.fn("ProjectStatusStore.clear")(function* (
      origin: string,
      member: string,
      board: string,
      item: string,
    ) {
      if (!sql) {
        memory.delete(key(origin, member, board, item));
        return;
      }
      yield* sql`DELETE FROM banneret_project_status
        WHERE origin = ${origin} AND member = ${member} AND board = ${board} AND item = ${item}
      `.pipe(Effect.orDie);
    }),
  };
});

export type ProjectStatusStore = Effect.Success<typeof make>;
