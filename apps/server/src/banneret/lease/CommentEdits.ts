// When protocol comments were last edited, for the lease fold: an edited `claim:` or `release:`
// counts for nothing (docs/banneret/relay-v1/README.md, "Lease protocol"). Upstream's issue comments
// carry no edit time, so it comes from the driver's `banneretCommentEdits` hook (GitHub and GitLab
// ship one). A tracker without the hook cannot hold a lease: its read fails rather than skip the rule.
import type { IssueTrackerKind } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as BuiltInDrivers from "../../sourceControl/builtInDrivers.ts";
import { type CommentTimes, type FindTracker, trackerDrivers } from "../trackers.ts";

export class CommentEditsError extends Schema.TaggedError<CommentEditsError>()(
  "CommentEditsError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export interface CommentEditsShape {
  /** Comment id to its edit times. Fails for a tracker that cannot report them. */
  readonly read: (input: {
    readonly tracker: IssueTrackerKind;
    readonly host: string;
    readonly scope: string;
    readonly commentIds: ReadonlyArray<string>;
  }) => Effect.Effect<ReadonlyMap<string, CommentTimes>, CommentEditsError>;
}

export class CommentEdits extends Context.Service<CommentEdits, CommentEditsShape>()(
  "t3/banneret/lease/CommentEdits",
) {}

export const fromTrackers = (find: FindTracker): CommentEditsShape => ({
  read: Effect.fn("CommentEdits.read")(function* (input) {
    const driver = find(input.tracker);
    const hook = driver?.commentEdits;
    if (driver === undefined || hook === undefined) {
      return yield* new CommentEditsError({
        message: `${driver?.name ?? input.tracker} cannot say when comments were edited, so its leases cannot be read.`,
      });
    }
    if (input.commentIds.length === 0) return new Map<string, CommentTimes>();
    return yield* hook({
      host: input.host,
      repository: input.scope,
      commentIds: input.commentIds,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new CommentEditsError({
            message: `${driver.name} would not say when the lease comments were edited.`,
            cause,
          }),
      ),
    );
  }),
});

export const layer = Layer.effect(
  CommentEdits,
  Effect.map(BuiltInDrivers.SourceControlDrivers, (drivers) =>
    CommentEdits.of(fromTrackers(trackerDrivers(drivers))),
  ),
);
