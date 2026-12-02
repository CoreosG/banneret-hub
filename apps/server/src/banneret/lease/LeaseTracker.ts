import { IssueOperationError, type TaskLeaseRef } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { SourceControlDrivers } from "../../sourceControl/builtInDrivers.ts";
import {
  asSignedIn,
  type FindTracker,
  isHostName,
  isRepositoryPath,
  TrackerSignInError,
  trackerDrivers,
} from "../trackers.ts";

const isSignInError = Schema.is(TrackerSignInError);

export type LeaseIssue = Omit<TaskLeaseRef, "relayOrigin">;

export function repositoryTracker(find: FindTracker) {
  const target = Effect.fn("LeaseTracker.target")(function* (ref: LeaseIssue) {
    const driver = find(ref.tracker);
    const name = driver?.name ?? ref.tracker;
    const api = driver?.issues;
    if (driver === undefined || api === undefined) {
      return yield* new IssueOperationError({
        operation: "lease",
        detail: `No ${name} driver on this machine can take or release tasks.`,
      });
    }
    if (!isHostName(ref.host) || !isRepositoryPath(ref.scope) || !/^[1-9]\d*$/.test(ref.key)) {
      return yield* new IssueOperationError({
        operation: "lease",
        detail: `The task needs a ${name} repository and issue number.`,
      });
    }
    return {
      api,
      driver,
      target: { cwd: "/", host: ref.host, scope: ref.scope, key: ref.key },
    };
  });
  return {
    detail: Effect.fn(function* (ref: LeaseIssue) {
      const { api, target: issue } = yield* target(ref);
      const detail = yield* api.getIssue(issue);
      return {
        ...detail,
        tracker: api.kind,
        host: issue.host,
        scope: issue.scope,
        capabilities: api.capabilities,
      };
    }),
    pausePullRequest: Effect.fn(function* (
      ref: LeaseIssue,
      repository: string,
      number: number,
      viewer: string,
      applied: boolean,
      label: string,
    ) {
      const { driver } = yield* target(ref);
      const prs = driver.pullRequests;
      const setLabels = prs?.setLabels;
      if (!prs || !setLabels || !isRepositoryPath(repository))
        return yield* new IssueOperationError({
          operation: "lease",
          detail: "Pull request labels are unavailable.",
        });
      const pr = { cwd: "/", host: ref.host, repository, number };
      yield* asSignedIn(driver, pr, (login) =>
        Effect.gen(function* () {
          if (login.toLowerCase() !== viewer.toLowerCase())
            return yield* new IssueOperationError({
              operation: "lease",
              detail: `The pull request account is ${login}. The lease holder is ${viewer}.`,
            });
          const current = yield* prs.getChangeRequest(pr);
          if (current.state !== "open" || (applied && !current.isDraft)) return;
          const has = current.labels.some(
            (name) => name.name.toLowerCase() === label.toLowerCase(),
          );
          if (has !== applied) yield* setLabels({ ...pr, labels: [label], applied });
        }),
      ).pipe(
        Effect.catchIf(
          isSignInError,
          (error) => new IssueOperationError({ operation: "lease", detail: error.message }),
        ),
      );
    }),
    comments: Effect.fn(function* (ref: LeaseIssue & { cursor: string }) {
      const { api, target: issue } = yield* target(ref);
      return yield* api.getComments({ ...issue, cursor: ref.cursor });
    }),
    comment: Effect.fn(function* (ref: LeaseIssue & { body: string }) {
      const { api, target: issue } = yield* target(ref);
      if (!api.comment)
        return yield* new IssueOperationError({
          operation: "lease",
          detail: "Comments are unavailable.",
        });
      yield* api.comment({ ...issue, body: ref.body });
    }),
    update: Effect.fn(function* (
      ref: LeaseIssue & { labels?: ReadonlyArray<string>; assignees?: ReadonlyArray<string> },
    ) {
      const { api, target: issue } = yield* target(ref);
      if (!api.update)
        return yield* new IssueOperationError({
          operation: "lease",
          detail: "Issue updates are unavailable.",
        });
      yield* api.update({ ...issue, labels: ref.labels, assignees: ref.assignees });
    }),
  };
}

export class LeaseTracker extends Context.Service<
  LeaseTracker,
  ReturnType<typeof repositoryTracker>
>()("t3/banneret/lease/LeaseTracker") {}
export const layer = Layer.effect(
  LeaseTracker,
  Effect.map(SourceControlDrivers, (drivers) => repositoryTracker(trackerDrivers(drivers))),
);
