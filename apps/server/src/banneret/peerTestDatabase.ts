import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

/** An integration test can give its peer's authenticated transport the toolkit's database. */
export const PeerTestDatabase = Context.Reference<SqlClient.SqlClient | null>(
  "Banneret/PeerTestDatabase",
  { defaultValue: () => null },
);

export const withPeerTestDatabase = <E, R>(memory: Layer.Layer<SqlClient.SqlClient, E, R>) =>
  Layer.unwrap(
    Effect.map(PeerTestDatabase, (sql) =>
      sql === null ? memory : Layer.succeed(SqlClient.SqlClient, sql),
    ),
  );
