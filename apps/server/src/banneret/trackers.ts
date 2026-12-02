// Banneret Hub: the driver that serves a task's or a review's tracker. Every Banneret path that reads or
// writes a tracker finds its driver here, from the ref's `tracker`, and passes the ref's host on every call.
import type { SourceControlDriverInstance } from "@t3tools/source-control-core/server/driver";
import type { IssueTrackerApi } from "@t3tools/source-control-core/server/IssueTracker";
import { fromTrackers } from "../issue/IssueTrackerRegistry.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import {
  type SourceControlDriverEntry,
  SourceControlDrivers,
} from "../sourceControl/builtInDrivers.ts";

/** When the edit times of protocol comments were written and last edited, by comment id. */
export interface CommentTimes {
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A driver's `banneretCommentEdits` hook (packages/source-control-*\/src/server/banneretCommentEdits.ts). */
export type CommentEditsHook = (input: {
  readonly host: string;
  readonly repository: string;
  readonly commentIds: ReadonlyArray<string>;
}) => Effect.Effect<ReadonlyMap<string, CommentTimes>, { readonly _tag: string }>;

export interface TrackerDriver {
  readonly tracker: string;
  /** The name the driver reports, for buttons and messages. */
  readonly name: string;
  readonly issues: IssueTrackerApi | undefined;
  readonly pullRequests: SourceControlDriverInstance["pullRequests"];
  readonly commentEdits: CommentEditsHook | undefined;
  /** The ref a repository publishes change request `number`'s head under; absent when the host has none. */
  readonly headRef: ((number: number) => string) | undefined;
}

export type FindTracker = (tracker: string) => TrackerDriver | undefined;

/** The lookup for paths built outside the lease and feed layers. Unset, it finds no tracker, so they refuse. */
export const Trackers = Context.Reference<FindTracker>("t3/banneret/Trackers", {
  defaultValue: () => () => undefined,
});

/** The tracker lookup over the drivers this server runs, through upstream's issue tracker registry. */
export const trackerDrivers = (drivers: ReadonlyArray<SourceControlDriverEntry>): FindTracker => {
  const registry = fromTrackers(drivers.flatMap(({ instance }) => instance.issues ?? []));
  return (tracker) => {
    const issues = registry.get(tracker as Parameters<typeof registry.get>[0]) ?? undefined;
    const entry =
      drivers.find(({ instance }) => issues !== undefined && instance.issues === issues) ??
      drivers.find(({ driver }) => driver.kind === tracker);
    if (entry === undefined) return undefined;
    const instance = entry.instance as SourceControlDriverInstance & {
      readonly banneretCommentEdits?: CommentEditsHook;
    };
    return {
      tracker,
      name: entry.driver.definition.label,
      issues: issues ?? instance.issues,
      pullRequests: instance.pullRequests,
      commentEdits: instance.banneretCommentEdits,
      headRef: entry.driver.definition.changeRequestHeadRef,
    };
  };
};

/** A bare host name with an optional port, so it cannot carry a scheme, user, path or query into a URL. */
export const isHostName = (host: string) =>
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$/i.test(
    host,
  );

/**
 * A host another agent named that this machine may contact: a public-looking name, never an IP literal,
 * `localhost` or a single label, so an ask cannot point the reviewer's machine into its own network.
 */
export const isNamedHost = (host: string) => {
  const name = host.replace(/:\d+$/, "").toLowerCase();
  const labels = name.split(".");
  return (
    isHostName(host) &&
    labels.length > 1 &&
    /[a-z]/.test(labels.at(-1) ?? "") &&
    labels.at(-1) !== "localhost"
  );
};

/** A repository path on a host: `owner/name`, or nested groups, with no empty, `.` or `..` segment. */
export const isRepositoryPath = (path: string) =>
  /^[\w.-]+(?:\/[\w.-]+)+$/.test(path) &&
  path.split("/").every((segment) => segment !== "." && segment !== "..");

export class TrackerSignInError extends Schema.TaggedError<TrackerSignInError>()(
  "TrackerSignInError",
  { message: Schema.String },
) {}

/**
 * Runs `use` with the person's login on `host`. A driver that can pin the credential it proved the login with
 * does so. Any other driver (GitLab) asks for the login first and writes with a second call: a login changed
 * on this machine between the two calls would write as that other account.
 */
export const asSignedIn = <A, E, R>(
  driver: TrackerDriver,
  target: { readonly host: string; readonly repository: string },
  use: (viewer: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | TrackerSignInError | { readonly _tag: string }, R> => {
  const verify = driver.pullRequests?.withVerifiedCredential;
  if (verify !== undefined)
    return verify({ cwd: "/", host: target.host, repository: target.repository }, (identity) =>
      use(identity.viewer),
    );
  if (driver.issues === undefined)
    return Effect.fail(
      new TrackerSignInError({ message: `${driver.name} cannot say who is signed in.` }),
    );
  return driver.issues.getViewer({ cwd: "/", host: target.host }).pipe(
    Effect.mapError(
      () =>
        new TrackerSignInError({ message: `Sign in to ${driver.name} on ${target.host} first.` }),
    ),
    Effect.flatMap(use),
  );
};

export const layer = Layer.effect(Trackers, Effect.map(SourceControlDrivers, trackerDrivers));
