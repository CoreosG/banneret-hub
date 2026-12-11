// @effect-diagnostics nodeBuiltinImport:off -- the check follows links the way the readers it guards do.
// Banneret Hub: upstream's asset route, file reader, content search and diffs hand a file's contents
// to any client, so a company's file transfer lock covers them too. It reaches only a machine the
// company provides, where it covers every file; a person's own machine serves them as upstream does.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import { HttpServerResponse } from "effect/http";

import { isCompanyMachine } from "../relay/Enrolment.ts";
import { hostAllowsTransfer, transferAccess } from "./transferAccess.ts";

const allowedBy = Effect.fnUntraced(function* (
  { check, ownersFor }: Effect.Success<ReturnType<typeof transferAccess>>,
  realPath: string,
) {
  // The person's own switch hides the transfer actions; it never hides their own files. So only a
  // company's files, and contested ones (null) that may be a company's, run the full check.
  if ([...ownersFor(realPath)].some((owner) => owner === null || owner?.kind === "enterprise")) {
    yield* check(realPath);
    return true;
  }
  return yield* hostAllowsTransfer;
});

const companyAllows = (realPath: string) =>
  Effect.flatMap(transferAccess(realPath), (access) => allowedBy(access, realPath));

const realPathOf = (value: string) =>
  Effect.promise(() => NodeFSP.realpath(value).catch(() => NodePath.resolve(value)));

// Git compares a whole repository, wherever inside it the question was asked.
const repositoryRootOf = (folder: string) =>
  Effect.promise(async () => {
    for (let current = folder; ; current = NodePath.dirname(current)) {
      const found = await NodeFSP.lstat(NodePath.join(current, ".git")).then(
        () => true,
        () => false,
      );
      if (found) return current;
      if (current === NodePath.dirname(current)) return folder;
    }
  });

const companyAllowsFolder = Effect.fnUntraced(function* (realFolder: string) {
  // The company's own lock covers every file, so there is no need to look for projects.
  if (!(yield* hostAllowsTransfer)) return false;
  const access = yield* transferAccess(realFolder);
  for (const covered of [realFolder, ...access.roots]) {
    if (!(yield* allowedBy(access, covered))) return false;
  }
  return true;
});

const onCompanyMachine = <E>(allowed: Effect.Effect<boolean, E>) =>
  isCompanyMachine() ? allowed.pipe(Effect.orElseSucceed(() => false)) : Effect.succeed(true);

/** Whether this real path's contents may be sent to a client. A decision that cannot be made is a no. */
export const assetFileAllowed = (realPath: string) => onCompanyMachine(companyAllows(realPath));

/** `assetFileAllowed` for a path that may be relative to a folder, or go through links. */
export const linkedFileAllowed = (...segments: [string, ...Array<string>]) =>
  onCompanyMachine(
    Effect.flatMap(
      Effect.suspend(() => realPathOf(NodePath.resolve(...segments))),
      companyAllows,
    ),
  );

/** The company's own lock alone, for file text no folder can be named for. */
export const hostTextAllowed = Effect.suspend(() => onCompanyMachine(hostAllowsTransfer));

/**
 * Whether a search of this folder may send its matching lines. One locked file anywhere inside
 * refuses the whole folder.
 */
export const folderTextAllowed = (folder: string) =>
  onCompanyMachine(Effect.flatMap(realPathOf(folder), companyAllowsFolder));

/** Whether a diff taken in this folder may be sent. It can show any file of the repository. */
export const repositoryTextAllowed = (folder: string) =>
  onCompanyMachine(
    realPathOf(folder).pipe(Effect.flatMap(repositoryRootOf), Effect.flatMap(companyAllowsFolder)),
  );

/** Whether matches found by searching `folder` may be sent, when a link led some of them outside. */
export const linkedMatchesAllowed = (folder: string, relativePaths: ReadonlyArray<string>) =>
  onCompanyMachine(
    Effect.gen(function* () {
      const root = yield* realPathOf(folder);
      for (const relativePath of new Set(relativePaths)) {
        const real = yield* realPathOf(NodePath.join(root, relativePath));
        if (!NodePath.relative(root, real).startsWith("..")) continue;
        if (!(yield* companyAllows(real))) return false;
      }
      return true;
    }),
  );

/** The asset route's answer for a file the lock refuses, so a viewer can tell it from a missing one. */
export const lockedAssetResponse = () =>
  HttpServerResponse.jsonUnsafe(
    { reason: "company_locked" },
    { status: 403, headers: { "cache-control": "private, no-store" } },
  );
