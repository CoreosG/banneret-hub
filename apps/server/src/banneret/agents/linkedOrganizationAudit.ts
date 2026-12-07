import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

class LinkedOrganizationAuditUnavailable extends Schema.TaggedError<LinkedOrganizationAuditUnavailable>()(
  "LinkedOrganizationAuditUnavailable",
  {},
) {}

export const recordLinkedOrganization = Effect.fn("BanneretLinkedOrganization.audit")(function* <
  A,
  E,
  R,
>(
  entry: {
    readonly nonce: string;
    readonly action: string;
    readonly attribution: string;
    readonly sourceThread: string;
    readonly sourceEnvironment: string;
    readonly targetThread: string;
    readonly projectId: string | null;
  },
  operation: Effect.Effect<A, E, R>,
) {
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  if (!sql) return yield* new LinkedOrganizationAuditUnavailable();
  const now = yield* Clock.currentTimeMillis;
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_linked_organization_audit (
    nonce TEXT PRIMARY KEY NOT NULL, action TEXT NOT NULL, attribution TEXT NOT NULL,
    source_thread TEXT NOT NULL, source_environment TEXT NOT NULL, target_thread TEXT NOT NULL,
    project_id TEXT, attempted_at INTEGER NOT NULL, outcome TEXT NOT NULL
  )`;
  yield* sql`INSERT INTO banneret_linked_organization_audit
    (nonce, action, attribution, source_thread, source_environment, target_thread, project_id, attempted_at, outcome)
    VALUES (${entry.nonce}, ${entry.action}, ${entry.attribution}, ${entry.sourceThread},
      ${entry.sourceEnvironment}, ${entry.targetThread}, ${entry.projectId}, ${now}, 'attempted')`;
  return yield* operation.pipe(
    Effect.onExit((exit) =>
      sql`
    UPDATE banneret_linked_organization_audit
    SET outcome = ${Exit.isSuccess(exit) ? "completed" : "outcome_unknown"}
    WHERE nonce = ${entry.nonce}`.pipe(
        Effect.asVoid,
        Effect.catch((error) =>
          Effect.logWarning("Could not finalize linked organization audit", error),
        ),
      ),
    ),
  );
});
