import type { TaskLeaseError } from "@t3tools/contracts";
// Banneret Hub: the driver that serves a task's or a review's tracker. Every Banneret path that reads or
// writes a tracker finds its driver here, from the ref's `tracker`, and passes the ref's host on every call.
import type { SourceControlDriverInstance } from "@t3tools/source-control-core/server/driver";
import type { IssueTrackerApi } from "@t3tools/source-control-core/server/IssueTracker";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type { SourceControlDriver } from "@t3tools/source-control-core/server/driver";
import { SourceControlDrivers } from "../sourceControl/builtInDrivers.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";

/** A driver this server runs, with the definition the tracker lookup reads its label and refs from. */
export interface SourceControlDriverEntry {
  readonly driver: Pick<SourceControlDriver, "kind" | "definition">;
  readonly instance: SourceControlDriverInstance;
}

/**
 * Every driver this server runs, built now. Upstream builds drivers on first use; the Hub's tracker
 * lookup is synchronous, so its layers build them all at startup, as before v0.1.15.
 */
export const loadedDriverEntries = Effect.gen(function* () {
  const drivers = yield* SourceControlDrivers;
  const entries = yield* Effect.forEach(drivers.kinds, (kind) =>
    drivers.get(kind).pipe(
      Effect.map((instance): ReadonlyArray<SourceControlDriverEntry> => {
        const definition = sourceControlDefinitions.definitions.find((d) => d.kind === kind);
        return instance === null || definition === undefined
          ? []
          : [{ driver: { kind, definition }, instance }];
      }),
    ),
  );
  return entries.flat();
});

/** When the edit times of protocol comments were written and last edited, by comment id. */
export interface CommentTimes {
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly edited?: boolean;
}

/** A driver's comment-edit hook (packages/source-control-*\/src/server/banneretCommentEdits.ts). */
export type CommentEditsHook = (input: {
  readonly host: string;
  readonly repository: string;
  readonly commentIds: ReadonlyArray<string>;
}) => Effect.Effect<ReadonlyMap<string, CommentTimes>, { readonly _tag: string }>;

interface ProjectAddress {
  readonly host: string;
  readonly repository: string;
  readonly viewer: string;
  readonly project: string;
  readonly item: string;
}

export interface TrackerProjects {
  readonly convert: (
    input: ProjectAddress & {
      readonly draft: string | undefined;
      readonly repositoryId: string;
      readonly resolveOnly: boolean;
    },
  ) => Effect.Effect<string, TaskLeaseError>;
  readonly status: (
    input: ProjectAddress & {
      readonly key: string;
      readonly field: string;
      readonly option: string;
    },
  ) => Effect.Effect<void, TaskLeaseError>;
}

export interface TrackerDriver {
  readonly tracker: string;
  /** The name the driver reports, for buttons and messages. */
  readonly name: string;
  readonly issues: IssueTrackerApi | undefined;
  readonly pullRequests: SourceControlDriverInstance["pullRequests"];
  readonly projects?: TrackerProjects;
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
  const registry = new Map<string, IssueTrackerApi>(
    drivers.flatMap(({ instance }) =>
      instance.issues ? [[instance.issues.kind, instance.issues]] : [],
    ),
  );
  return (tracker) => {
    const issues = registry.get(tracker);
    const entry =
      drivers.find(({ instance }) => issues !== undefined && instance.issues === issues) ??
      drivers.find(({ driver }) => driver.kind === tracker);
    if (entry === undefined) return undefined;
    const instance = entry.instance as SourceControlDriverInstance & {
      readonly banneretTracker?: {
        readonly commentEdits: CommentEditsHook;
        readonly projects?: TrackerProjects;
      };
    };
    return {
      tracker,
      name: entry.driver.definition.label,
      issues: issues ?? instance.issues,
      pullRequests: instance.pullRequests,
      commentEdits: instance.banneretTracker?.commentEdits,
      ...(instance.banneretTracker?.projects && { projects: instance.banneretTracker.projects }),
      headRef: entry.driver.definition.changeRequestHeadRef,
    };
  };
};

/** A DNS name with an optional TCP port. ASCII IDN labels are accepted as written. */
export const isNamedHost = (host: string) => {
  const match =
    /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)(?::([1-9]\d{0,4}))?$/i.exec(
      host,
    );
  if (!match || match[0] !== host) return false;
  const name = match[1]!.toLowerCase();
  const last = name.slice(name.lastIndexOf(".") + 1);
  // A numeric or hexadecimal last label can make the URL parser interpret the host as IPv4.
  return (
    name.length <= 253 &&
    last !== "localhost" &&
    /[a-z]/.test(last) &&
    !/^0x[0-9a-f]*$/.test(last) &&
    (match[2] === undefined || Number(match[2]) <= 65535)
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
 * does so. Any other driver (GitLab) checks the login separately from the write. See the provider seams PRD for that window.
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
        // oxlint-disable-next-line t3code/require-error-cause -- The client gets a fixed sign-in error without the original credential or response.
        new TrackerSignInError({ message: `Sign in to ${driver.name} on ${target.host} first.` }),
    ),
    Effect.flatMap(use),
  );
};

export const layer = Layer.effect(Trackers, Effect.map(loadedDriverEntries, trackerDrivers));
