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
import { enterpriseProjects } from "./relay/Facts.ts";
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

const FIRST_START = "2026-12-10T00:00:00.000Z";
const BEFORE = "2026-12-01T00:00:00.000Z";
const AFTER = "2026-12-11T00:00:00.000Z";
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

const claims = (entries: Record<string, boolean>) =>
  Object.fromEntries(
    Object.entries(entries).map(([key, removed]) => [key, { updatedAt: BEFORE, removed }]),
  );
const claiming = (
  id: string,
  kind: BanneretWorkspace["kind"],
  entries: Record<string, boolean>,
): BanneretWorkspace => ({
  id,
  name: id,
  kind,
  projectKeys: Object.keys(entries)
    .filter((key) => !entries[key])
    .sort(),
  projectClaims: claims(entries),
  updatedAt: BEFORE,
  ...(kind === "enterprise" && { relay: { origin: RELAY, displayName: "Company" } }),
});

const backfillLayer = (rows: ReadonlyArray<ProjectRow>) =>
  Layer.mergeAll(
    layer,
    Layer.mock(ProjectStoreV2)({ list: () => Effect.sync(() => rows) }),
    Layer.mock(ProjectEnrichmentService)({
      readRepositoryIdentity: (root) => Effect.succeed(identityOf(root)),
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

describe("company folder claim backfill", () => {
  const rows = ["kept", "released", "solo", "contested", "later"].map((name) =>
    projectRow(name, name === "later" ? AFTER : BEFORE),
  );
  const company = claiming("company", "enterprise", {
    [repo("kept")]: false,
    [repo("released")]: false,
    [folder("released")]: true,
    [repo("solo")]: false,
    [repo("contested")]: false,
    [repo("later")]: false,
  });
  const solo = claiming("mine", "solo", { [folder("solo")]: false, [repo("contested")]: false });

  it.effect("claims only the folders of existing, undisputed company projects, once", () =>
    Effect.gen(function* () {
      yield* Workspaces.put({ workspaces: [company, solo] });
      expect(yield* reported(rows)).toEqual([]);

      yield* backfillCompanyFolderClaims(FIRST_START);
      const after = (yield* Workspaces.list()).workspaces;
      const stored = after.find((entry) => entry.id === "company")!;
      expect(stored.projectKeys).toEqual([...company.projectKeys, folder("kept")].sort());
      expect(stored.updatedAt).toBe(BEFORE);
      expect(after.find((entry) => entry.id === "mine")).toEqual(solo);
      expect(yield* reported(rows)).toEqual(["kept"]);

      // A client's older copy does not undo it.
      yield* Workspaces.put({ workspaces: [company] });
      expect(yield* reported(rows)).toEqual(["kept"]);

      // A second start changes nothing, though "later" now predates it.
      const settled = (yield* Workspaces.list()).workspaces;
      yield* backfillCompanyFolderClaims("2026-12-12T00:00:00.000Z");
      expect((yield* Workspaces.list()).workspaces).toEqual(settled);

      // A release the person made wins over the backfilled claim.
      yield* Workspaces.put({
        workspaces: [withWorkspaceClaims(company, new Map([[folder("kept"), true]]), BEFORE)],
      });
      expect(yield* reported(rows)).toEqual([]);
    }).pipe(Effect.provide(backfillLayer(rows))),
  );

  it.effect("retries an unfinished run with the first start's cutoff", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = yield* Workspaces.workspacesFilePath;
      yield* Workspaces.put({ workspaces: [company, solo] });
      yield* fs.writeFileString(file, "{not json");
      expect((yield* Effect.exit(backfillCompanyFolderClaims(FIRST_START)))._tag).toBe("Failure");

      yield* fs.remove(file);
      yield* Workspaces.put({ workspaces: [company, solo] });
      yield* backfillCompanyFolderClaims("2026-12-12T00:00:00.000Z");
      expect(yield* reported(rows)).toEqual(["kept"]);
    }).pipe(Effect.provide(backfillLayer(rows))),
  );
});
