import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { type BanneretWorkspace, EnvironmentId, withWorkspaceClaims } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { type ProjectRow, ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { backfillCompanyFolderClaims } from "./companyFolderBackfill.ts";
import { enterpriseProjects, ownersByKey } from "./relay/Facts.ts";
import * as Workspaces from "./Workspaces.ts";

const layer = ServerConfig.layerTest(process.cwd(), { prefix: "banneret-workspaces-test-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

const workspace = (overrides: Partial<BanneretWorkspace> = {}): BanneretWorkspace => ({
  id: "w1",
  name: "Client work",
  kind: "solo",
  projectKeys: ["repo:github.com/acme/site"],
  updatedAt: "2026-11-26T10:00:00.000Z",
  ...overrides,
});

describe("BanneretWorkspaces", () => {
  it.effect("starts empty, stores puts in the state dir, and keeps the newest copy", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* Workspaces.workspacesFilePath;
      expect(yield* Workspaces.list()).toEqual({ workspaces: [] });

      const newer = workspace({ name: "Renamed", updatedAt: "2026-11-26T11:00:00.000Z" });
      yield* Workspaces.put({ workspaces: [newer] });
      // A stale client's older copy does not overwrite the newer one.
      const afterStale = yield* Workspaces.put({ workspaces: [workspace()] });
      expect(afterStale.workspaces).toEqual([newer]);

      const deleted = workspace({ deleted: true, updatedAt: "2026-11-26T12:00:00.000Z" });
      yield* Workspaces.put({ workspaces: [deleted, workspace({ id: "w2" })] });
      expect(yield* fs.exists(file)).toBe(true);
      expect((yield* Workspaces.list()).workspaces).toEqual([deleted, workspace({ id: "w2" })]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("serializes concurrent puts so neither change is lost", () =>
    Effect.gen(function* () {
      yield* Effect.all(
        [
          Workspaces.put({ workspaces: [workspace({ id: "a" })] }),
          Workspaces.put({ workspaces: [workspace({ id: "b" })] }),
        ],
        { concurrency: "unbounded" },
      );
      expect((yield* Workspaces.list()).workspaces.map((entry) => entry.id)).toEqual(["a", "b"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("reads a corrupt file as empty", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = yield* Workspaces.workspacesFilePath;
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, "{not json");
      expect(yield* Workspaces.list()).toEqual({ workspaces: [] });
    }).pipe(Effect.provide(layer)),
  );
});

/** Either side of v0.1.1409, which first required a folder claim. */
const BEFORE = "2026-12-01T00:00:00.000Z";
const AFTER = "2026-12-10T11:51:00.000Z";
const RELAY = "https://relay.example";

const projectRow = (name: string, createdAt = BEFORE) =>
  ({ projectId: name, workspaceRoot: `/src/${name}`, createdAt }) as unknown as ProjectRow;

/** Each project is a checkout of the repository named after its folder. */
const identityOf = (workspaceRoot: string) => {
  const name = workspaceRoot.slice("/src/".length);
  return {
    canonicalKey: `github.com/acme/${name}`,
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: `https://github.com/acme/${name}.git`,
    },
  };
};
const repo = (name: string) => `repo:github.com/acme/${name}`;
const folder = (name: string) => `path:env-1:/src/${name}`;

const claiming = (
  id: string,
  kind: BanneretWorkspace["kind"],
  entries: Record<string, boolean>,
  claimedAt: Record<string, string> = {},
): BanneretWorkspace => ({
  id,
  name: id,
  kind,
  projectKeys: Object.keys(entries)
    .filter((key) => !entries[key])
    .sort(),
  projectClaims: Object.fromEntries(
    Object.entries(entries).map(([key, removed]) => [
      key,
      { updatedAt: claimedAt[key] ?? BEFORE, removed },
    ]),
  ),
  updatedAt: BEFORE,
  ...(kind === "enterprise" && { relay: { origin: RELAY, displayName: "Company" } }),
});

/** `unreadable` names the folders whose repository cannot be read, until it is emptied. */
const backfillLayer = (rows: ReadonlyArray<ProjectRow>, unreadable = new Set<string>()) =>
  Layer.mergeAll(
    layer,
    Layer.mock(ProjectStoreV2)({ list: () => Effect.sync(() => rows) }),
    Layer.mock(ProjectEnrichmentService)({
      readRepositoryIdentity: (root) =>
        Effect.sync(() => (unreadable.has(root) ? null : identityOf(root))),
    }),
    Layer.mock(ServerEnvironmentIdentity)({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("env-1")),
    }),
  );

const reported = (rows: ReadonlyArray<ProjectRow>) =>
  Effect.map(Workspaces.list(), ({ workspaces }) => [
    ...enterpriseProjects({
      workspaces,
      projects: rows.map((row) => ({
        id: row.projectId,
        workspaceRoot: row.workspaceRoot,
        repositoryIdentity: identityOf(row.workspaceRoot),
      })),
      relayOrigin: RELAY,
      environmentId: "env-1",
    }).keys(),
  ]);

const markerPath = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(
    path.dirname(yield* Workspaces.workspacesFilePath),
    "company-folder-backfill.json",
  );
});

describe("company folder claim backfill", () => {
  const names = ["kept", "released", "solo", "deleted", "contested", "newproject", "newclaim"];
  const rows = names.map((name) => projectRow(name, name === "newproject" ? AFTER : BEFORE));
  const company = claiming(
    "company",
    "enterprise",
    {
      ...Object.fromEntries(names.map((name) => [repo(name), false])),
      [folder("released")]: true,
    },
    { [repo("newclaim")]: AFTER },
  );
  const solo = claiming("mine", "solo", { [folder("solo")]: false, [repo("contested")]: false });
  const gone = { ...claiming("gone", "solo", { [folder("deleted")]: true }), deleted: true };

  it.effect("claims only what a company already had before the folder claim was required", () =>
    Effect.gen(function* () {
      yield* Workspaces.put({ workspaces: [company, solo, gone] });
      expect(yield* reported(rows)).toEqual([]);

      yield* backfillCompanyFolderClaims();
      const after = (yield* Workspaces.list()).workspaces;
      const stored = after.find((entry) => entry.id === "company")!;
      expect(stored.projectKeys).toEqual([...company.projectKeys, folder("kept")].sort());
      expect(stored.updatedAt).toBe(BEFORE);
      expect(after.filter((entry) => entry.id !== "company")).toEqual([gone, solo]);
      expect(yield* reported(rows)).toEqual(["kept"]);

      // A client's older copy does not undo it, and a second start changes nothing.
      yield* Workspaces.put({ workspaces: [company] });
      const settled = (yield* Workspaces.list()).workspaces;
      yield* backfillCompanyFolderClaims();
      expect((yield* Workspaces.list()).workspaces).toEqual(settled);

      // A release the person made wins over the backfilled claim.
      yield* Workspaces.put({
        workspaces: [withWorkspaceClaims(company, new Map([[folder("kept"), true]]), BEFORE)],
      });
      expect(yield* reported(rows)).toEqual([]);
    }).pipe(Effect.provide(backfillLayer(rows))),
  );

  it.effect("leaves a folder another workspace claims afterwards contested and unreported", () =>
    Effect.gen(function* () {
      yield* Workspaces.put({ workspaces: [company] });
      yield* backfillCompanyFolderClaims();
      expect(yield* reported([rows[0]!])).toEqual(["kept"]);

      yield* Workspaces.put({
        workspaces: [claiming("other", "solo", { [folder("kept")]: false })],
      });
      const owners = ownersByKey((yield* Workspaces.list()).workspaces);
      expect(owners.contested.has(folder("kept"))).toBe(true);
      expect(yield* reported([rows[0]!])).toEqual([]);
    }).pipe(Effect.provide(backfillLayer([rows[0]!]))),
  );

  const slow = ["found", "taken", "late"].map((name) => projectRow(name));
  const unreadable = new Set(slow.map((row) => row.workspaceRoot));

  it.effect("tries an unreadable repository again until it is read or a person decides", () =>
    Effect.gen(function* () {
      const held = claiming(
        "company",
        "enterprise",
        { [repo("found")]: false, [repo("taken")]: false, [repo("late")]: false },
        { [repo("late")]: AFTER },
      );
      yield* Workspaces.put({ workspaces: [held] });
      yield* backfillCompanyFolderClaims();
      yield* backfillCompanyFolderClaims();
      expect(yield* reported(slow)).toEqual([]);

      yield* Workspaces.put({
        workspaces: [claiming("mine", "solo", { [folder("taken")]: true })],
      });
      unreadable.clear();
      yield* backfillCompanyFolderClaims();
      expect(yield* reported(slow)).toEqual(["found"]);
      const fs = yield* FileSystem.FileSystem;
      expect(yield* fs.readFileString(yield* markerPath)).toBe('{"retry":[]}');
    }).pipe(Effect.provide(backfillLayer(slow, unreadable))),
  );

  it.effect("replaces a damaged marker, and writes none while workspaces are unreadable", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* Workspaces.workspacesFilePath;
      const marker = yield* markerPath;
      yield* Workspaces.put({ workspaces: [company] });
      yield* fs.writeFileString(file, "{not json");
      expect((yield* Effect.exit(backfillCompanyFolderClaims()))._tag).toBe("Failure");
      expect(yield* fs.exists(marker)).toBe(false);

      yield* fs.remove(file);
      yield* Workspaces.put({ workspaces: [company] });
      yield* fs.writeFileString(marker, "{not json");
      yield* backfillCompanyFolderClaims();
      expect(yield* reported([rows[0]!])).toEqual(["kept"]);
      expect(yield* fs.readFileString(marker)).toBe('{"retry":[]}');
    }).pipe(Effect.provide(backfillLayer([rows[0]!]))),
  );
});
