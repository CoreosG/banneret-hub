import { type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { chunksOf } from "effect/Array";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerConfig } from "../config.ts";
import { readOwnerThreadTitles } from "./ownerConfirmations.ts";

interface LabelTarget {
  readonly linkId: string;
  readonly threadId: ThreadId;
  readonly environmentId: EnvironmentId | null;
  readonly publicKey?: string;
}

const keyOf = ({ linkId, threadId }: LabelTarget) => `${linkId}/${threadId}`;

export const crossWorkspaceLabels = Effect.fn("BanneretCrossWorkspace.labels")(function* (
  targets: ReadonlyArray<LabelTarget>,
) {
  const sql = yield* SqlClient.SqlClient;
  const config = (yield* Effect.serviceOption(ServerConfig)).valueOrUndefined;
  const labels = new Map<string, { title: string; host: string }>();
  if (targets.length === 0) return labels;
  const grouped = new Map<
    string,
    { environment: EnvironmentId; publicKey: string; unresolved: LabelTarget[] }
  >();
  const stored = yield* sql<{ link_id: string; thread_id: ThreadId; title: string; host: string }>`
    SELECT link_id, thread_id, title, host FROM banneret_cross_workspace_labels
    WHERE ${sql.in("link_id", [...new Set(targets.map(({ linkId }) => linkId))])}`;
  for (const { link_id, thread_id, title, host } of stored)
    labels.set(`${link_id}/${thread_id}`, { title, host });
  for (const target of targets) {
    if (!target.environmentId || !target.publicKey || labels.has(keyOf(target))) continue;
    const key = `${target.environmentId}/${target.publicKey}`;
    const group = grouped.get(key) ?? {
      environment: target.environmentId,
      publicKey: target.publicKey,
      unresolved: [],
    };
    group.unresolved.push(target);
    grouped.set(key, group);
  }
  if (!config) return labels;
  yield* Effect.forEach(
    grouped.values(),
    ({ environment, publicKey, unresolved }) =>
      Effect.forEach(
        chunksOf(unresolved, 40),
        (group) =>
          Effect.gen(function* () {
            const reply = yield* readOwnerThreadTitles(
              environment,
              publicKey,
              group.map(({ threadId }) => threadId),
            ).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.provideService(ServerConfig, config),
              Effect.orElseSucceed(() => undefined),
            );
            if (!reply) return;
            const titles = new Map(reply.titles.map(({ id, title }) => [id, title]));
            for (const target of group) {
              const title = titles.get(target.threadId);
              if (!title) continue;
              labels.set(keyOf(target), { title, host: reply.host });
              yield* sql`INSERT OR IGNORE INTO banneret_cross_workspace_labels (link_id, thread_id, title, host)
        VALUES (${target.linkId}, ${target.threadId}, ${title}, ${reply.host})`;
            }
          }),
        { discard: true },
      ),
    { concurrency: 3, discard: true },
  );
  return labels;
});
