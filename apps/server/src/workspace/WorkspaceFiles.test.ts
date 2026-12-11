// @effect-diagnostics nodeBuiltinImport:off -- the test reads the zip bytes it downloads.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type AssetResource,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import { projectPathKey } from "../banneret/relay/Facts.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as Workspaces from "../banneret/Workspaces.ts";
import { issueAssetUrl } from "../assets/AssetAccess.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as NativeAppIconResolver from "../assets/NativeAppIconResolver.ts";
import * as WorkspacePreviewRevisions from "../assets/WorkspacePreviewRevisions.ts";
import { layerAssetRoute } from "../http.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as DirectoryProjects from "../banneret/files/DirectoryProjects.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { Features } from "../banneret/Features.ts";
import { repositoryTextAllowed } from "../banneret/files/assetFileAccess.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "./WorkspaceFileSystem.ts";
import * as WorkspaceFiles from "./WorkspaceFiles.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

let transfersOn = true;
let companyTransfersOn = true;
let companyRoot: string | undefined;
let companyKind: "solo" | "enterprise" = "solo";
/** A project no workspace claims, so it belongs to the Default workspace. */
let defaultRoot: string | undefined;
/** Whether the company that provides this machine leaves file transfer unlocked. */
let hostUnlocked = true;
// Each registration is newer, so it replaces the previous copy of the workspace.
let registrations = 0;
const env = EnvironmentId.make("file-tests");
const disabledWorkspace = "company-checkout";
const enterpriseWorkspace = "company-enterprise";
const layerServices = Layer.empty.pipe(
  Layer.provideMerge(
    Layer.succeed(Features, {
      ...Features.defaultValue(),
      hostAllows: () => Effect.sync(() => hostUnlocked),
      enabled: (feature, _origin, workspaceId) =>
        Effect.sync(
          () =>
            feature !== "workspaceFileTransfer" ||
            (workspaceId === disabledWorkspace || workspaceId === enterpriseWorkspace
              ? companyTransfersOn
              : transfersOn),
        ),
    }),
  ),
  Layer.provideMerge(
    WorkspaceFileSystem.layer.pipe(
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
    ),
  ),
  Layer.provideMerge(
    Layer.mock(KnownWorkspaces.KnownWorkspaces)({
      assertContains: () => Effect.void,
    }),
  ),
  Layer.provideMerge(
    DirectoryProjects.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProjectStoreV2)({
            listShells: () =>
              Effect.sync(() =>
                Object.entries({
                  "company-project": companyRoot,
                  "default-project": defaultRoot,
                }).flatMap(([id, workspaceRoot]) =>
                  workspaceRoot === undefined
                    ? []
                    : [{ id: ProjectId.make(id), workspaceRoot } as OrchestrationProjectShell],
                ),
              ),
          }),
          ServerSettings.layerTest(),
          Layer.mock(GitVcsDriver)({}),
        ),
      ),
    ),
  ),
  Layer.provideMerge(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
  Layer.provideMerge(AssetSigner.layer.pipe(Layer.provideMerge(ServerSecretStore.layer))),
  Layer.provideMerge(
    Layer.succeed(ServerEnvironmentIdentity, { getEnvironmentId: Effect.succeed(env) }),
  ),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "banneret-files-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

// The RPC handlers run behind a test route, so URLs are signed and verified with the same key.
const layerRpcRoute = HttpRouter.add(
  "POST",
  "/test-workspaces",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS orchestration_v2_projection_threads (
      project_id TEXT, payload_json TEXT, deleted_at TEXT
    )`;
    if (companyRoot === undefined) return HttpServerResponse.empty();
    yield* Workspaces.put({
      workspaces: [
        {
          id: companyKind === "enterprise" ? enterpriseWorkspace : disabledWorkspace,
          name: "Company checkout",
          kind: companyKind,
          ...(companyKind === "enterprise" && {
            relay: { origin: "https://relay.test", displayName: "Company" },
          }),
          projectKeys: [projectPathKey(env, companyRoot)],
          updatedAt: `2026-01-01T00:00:${String(registrations++).padStart(2, "0")}Z`,
        },
      ],
    });
    return HttpServerResponse.empty();
  }),
);

const layerFileRpcRoute = HttpRouter.add(
  "POST",
  "/test-rpc/*",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const method = decodeURIComponent(request.url.split("/test-rpc/")[1] ?? "");
    const input = yield* request.json;
    type Handler = (typeof WorkspaceFiles.rpcHandlers)[keyof typeof WorkspaceFiles.rpcHandlers];
    type Result = ReturnType<Handler>;
    const handler: (
      input: never,
    ) => Effect.Effect<unknown, Effect.Error<Result>, Effect.Services<Result>> =
      WorkspaceFiles.rpcHandlers[method as keyof typeof WorkspaceFiles.rpcHandlers];
    return yield* handler(input as never).pipe(
      Effect.map((result) => HttpServerResponse.jsonUnsafe({ ok: true, result })),
      Effect.catch((error) =>
        Effect.succeed(HttpServerResponse.jsonUnsafe({ ok: false, failure: error.failure })),
      ),
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
    ),
  ),
);

// Reads a file as `projects.readFile` does, for a text preview.
const layerReadRoute = HttpRouter.add(
  "POST",
  "/test-read",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const input = (yield* request.json) as unknown as { cwd: string; relativePath: string };
    const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
    return yield* files.readFile(input).pipe(
      Effect.map((file) => HttpServerResponse.jsonUnsafe({ contents: file.contents })),
      Effect.catch((error) => Effect.succeed(HttpServerResponse.jsonUnsafe({ error: error._tag }))),
    );
  }),
);

// Searches file contents as `projects.searchContents` does.
const layerSearchRoute = HttpRouter.add(
  "POST",
  "/test-search",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const input = (yield* request.json) as unknown as { cwd: string };
    const entries = yield* WorkspaceEntries.WorkspaceEntries;
    return yield* entries
      .searchContents({
        cwd: input.cwd,
        query: "work",
        limit: 50,
        caseSensitive: false,
        wholeWord: false,
        useRegex: false,
      })
      .pipe(
        Effect.map(({ matches }) =>
          HttpServerResponse.jsonUnsafe({ lines: matches.map((match) => match.lineContent) }),
        ),
        Effect.catch((error) =>
          Effect.succeed(HttpServerResponse.jsonUnsafe({ error: error._tag })),
        ),
      );
  }),
);

// What review diffs, thread diffs and pull request diffs ask before they send a patch.
const layerDiffRoute = HttpRouter.add(
  "POST",
  "/test-diff-allowed",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const input = (yield* request.json) as unknown as { cwd: string };
    return HttpServerResponse.jsonUnsafe({ allowed: yield* repositoryTextAllowed(input.cwd) });
  }),
);

// Signs one of upstream's asset links, as `assets.createUrl` does once it knows the workspace.
const layerAssetUrlRoute = HttpRouter.add(
  "POST",
  "/test-asset-url",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const input = (yield* request.json) as unknown as Parameters<typeof issueAssetUrl>[0];
    return HttpServerResponse.jsonUnsafe(yield* issueAssetUrl(input));
  }),
);

// What upstream's asset route needs beyond the transfer's own services.
const layerAssetServices = Layer.mergeAll(
  NodeHttpPlatform.layer,
  WorkspacePreviewRevisions.layer,
  Layer.mock(Orchestrator.OrchestratorV2)({}),
  Layer.mock(ProjectFaviconResolver.ProjectFaviconResolver)({}),
  Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
  Layer.mock(NativeAppIconResolver.NativeAppIconResolver)({}),
  Layer.succeed(BuiltInDrivers.SourceControlDrivers, BuiltInDrivers.fromInstances([])),
);

const app = HttpRouter.toWebHandler(
  Layer.mergeAll(
    layerRpcRoute,
    layerFileRpcRoute,
    layerAssetUrlRoute,
    layerReadRoute,
    layerSearchRoute,
    layerDiffRoute,
    layerAssetRoute,
    WorkspaceFiles.layerUploadRoute,
    WorkspaceFiles.layerDownloadRoute,
  ).pipe(Layer.provideMerge(layerAssetServices), Layer.provideMerge(layerServices)),
  { disableLogger: true },
);

const base = "http://server.test";
let cwd = "";

async function rpc(method: string, input: Record<string, unknown>) {
  const response = await app.handler(
    new Request(`${base}/test-rpc/${method}`, {
      method: "POST",
      body: JSON.stringify({ cwd, ...input }),
      headers: { "content-type": "application/json" },
    }),
  );
  const text = await response.text();
  if (response.status === 500) throw new Error(text);
  return JSON.parse(text) as {
    ok: boolean;
    failure?: string;
    result?: { relativeUrl: string; fileName: string };
  };
}

const write = (relativePath: string, contents: string) => {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(cwd, relativePath)), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(cwd, relativePath), contents);
};
const read = (relativePath: string) =>
  NodeFS.readFileSync(NodePath.join(cwd, relativePath), "utf8");
const exists = (relativePath: string) => NodeFS.existsSync(NodePath.join(cwd, relativePath));

/** Entries of a zip, inflated, checked against their CRC. */
function unzip(bytes: Buffer): Map<string, string | null> {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = bytes.readUInt16LE(end + 10);
  let cursor = bytes.readUInt32LE(end + 16);
  const entries = new Map<string, string | null>();
  for (let index = 0; index < count; index++) {
    expect(bytes.readUInt32LE(cursor)).toBe(0x02014b50);
    const method = bytes.readUInt16LE(cursor + 10);
    const crc = bytes.readUInt32LE(cursor + 16);
    const compressed = bytes.readUInt32LE(cursor + 20);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const offset = bytes.readUInt32LE(cursor + 42);
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    cursor += 46 + nameLength;
    if (name.endsWith("/")) {
      entries.set(name, null);
      continue;
    }
    const start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28);
    const data = bytes.subarray(start, start + compressed);
    const contents = method === 8 ? NodeZlib.inflateRawSync(data) : data;
    expect(NodeZlib.crc32(contents) >>> 0).toBe(crc);
    entries.set(name, contents.toString("utf8"));
  }
  return entries;
}

beforeAll(async () => {
  cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "banneret-files-"));
  const registered = await app.handler(new Request(base + "/test-workspaces", { method: "POST" }));
  expect(registered.status).toBe(204);
});
afterAll(async () => {
  await app.dispose();
  NodeFS.rmSync(cwd, { recursive: true, force: true });
});

it("pauses file transfer calls and signed URLs without deleting the files", async () => {
  write("keep.txt", "keep this");
  const signed = await rpc("workspaceFiles.createDownloadUrl", { relativePath: "keep.txt" });
  expect(signed.ok).toBe(true);
  const url = base + signed.result!.relativeUrl;
  try {
    transfersOn = false;
    expect(await rpc("workspaceFiles.createDownloadUrl", { relativePath: "keep.txt" })).toEqual({
      ok: false,
      failure: "feature_unavailable",
    });
    const denied = await app.handler(new Request(url));
    expect(denied.status).toBe(403);
  } finally {
    transfersOn = true;
  }
  expect(await (await app.handler(new Request(url))).text()).toBe("keep this");
});

it("rejects signing and redeeming uploads to a disabled workspace while Personal stays on", async () => {
  companyRoot = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(cwd, "company-")));
  const registered = await app.handler(new Request(base + "/test-workspaces", { method: "POST" }));
  expect(registered.status).toBe(204);
  const input = {
    relativePath: "blocked.txt",
    cwd: companyRoot,
    overwrite: false,
    sizeBytes: 3,
  };
  const signed = await rpc("workspaceFiles.createUploadUrl", input);
  expect(signed.ok).toBe(true);
  try {
    companyTransfersOn = false;
    for (const workspaceId of [undefined, null, "other"]) {
      expect(await rpc("workspaceFiles.createUploadUrl", { ...input, workspaceId })).toEqual({
        ok: false,
        failure: "feature_unavailable",
      });
    }
    const denied = await app.handler(
      new Request(base + signed.result!.relativeUrl, { method: "POST", body: "abc" }),
    );
    expect(denied.status).toBe(403);
    expect(NodeFS.existsSync(NodePath.join(companyRoot, input.relativePath))).toBe(false);
    expect((await rpc("workspaceFiles.createUploadUrl", { ...input, cwd })).ok).toBe(true);
  } finally {
    companyTransfersOn = true;
    companyRoot = undefined;
  }
});

describe("a company's file transfer lock", () => {
  const signIn = async (parent = cwd) => {
    companyKind = "enterprise";
    companyRoot = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(parent, "enterprise-")));
    NodeFS.writeFileSync(NodePath.join(companyRoot, "report.txt"), "company work");
    const registered = await app.handler(
      new Request(base + "/test-workspaces", { method: "POST" }),
    );
    expect(registered.status).toBe(204);
    return { relativePath: "report.txt", cwd: companyRoot };
  };
  const reset = () => {
    companyTransfersOn = true;
    companyKind = "solo";
    companyRoot = undefined;
    defaultRoot = undefined;
    hostUnlocked = true;
    transfersOn = true;
    Reflect.deleteProperty(process.env, "BANNERET_POOL_HOST_ID");
  };
  const read = async (root: string, relativePath: string) => {
    const response = await app.handler(
      new Request(base + "/test-read", {
        method: "POST",
        body: JSON.stringify({ cwd: root, relativePath }),
      }),
    );
    return (await response.json()) as { contents?: string; error?: string };
  };
  const folder = () => NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(cwd, "folder-")));
  const post = async <T>(route: string, root: string) => {
    const response = await app.handler(
      new Request(base + route, { method: "POST", body: JSON.stringify({ cwd: root }) }),
    );
    return (await response.json()) as T;
  };
  const search = (root: string) =>
    post<{ lines?: ReadonlyArray<string>; error?: string }>("/test-search", root);
  const diffAllowed = async (root: string) =>
    (await post<{ allowed: boolean }>("/test-diff-allowed", root)).allowed;
  const locked = { error: "WorkspaceContentLockedError" };

  it("keeps a locked file's text out of search results", async () => {
    try {
      const outer = folder();
      const { cwd: company } = await signIn(outer);
      const unrelated = folder();
      NodeFS.writeFileSync(NodePath.join(unrelated, "mine.txt"), "my own work");
      process.env.BANNERET_POOL_HOST_ID = "pool-host-1";
      expect(await search(company)).toEqual({ lines: ["company work"] });
      expect(await search(outer)).toEqual({ lines: ["company work"] });

      companyTransfersOn = false;
      expect(await search(company)).toEqual(locked);
      // One locked project inside the searched folder refuses the whole search.
      expect(await search(outer)).toEqual(locked);
      expect(await search(unrelated)).toEqual({ lines: ["my own work"] });

      // The lock of the company that provides the machine covers every folder.
      hostUnlocked = false;
      expect(await search(unrelated)).toEqual(locked);

      Reflect.deleteProperty(process.env, "BANNERET_POOL_HOST_ID");
      expect(await search(company)).toEqual({ lines: ["company work"] });
    } finally {
      reset();
    }
  });

  it("refuses a diff taken anywhere in a repository that holds a locked file", async () => {
    try {
      const repository = folder();
      NodeFS.mkdirSync(NodePath.join(repository, ".git"));
      const beside = NodePath.join(repository, "beside");
      NodeFS.mkdirSync(beside);
      const { cwd: company } = await signIn(repository);
      const unrelated = folder();
      process.env.BANNERET_POOL_HOST_ID = "pool-host-1";
      expect(await diffAllowed(beside)).toBe(true);

      companyTransfersOn = false;
      expect(await diffAllowed(company)).toBe(false);
      // The diff of a folder shows the whole repository, so a locked sibling refuses it too.
      expect(await diffAllowed(beside)).toBe(false);
      expect(await diffAllowed(unrelated)).toBe(true);
      hostUnlocked = false;
      expect(await diffAllowed(unrelated)).toBe(false);

      Reflect.deleteProperty(process.env, "BANNERET_POOL_HOST_ID");
      expect(await diffAllowed(company)).toBe(true);
    } finally {
      reset();
    }
  });

  it("does not reach the person's own machine, even in a company project", async () => {
    try {
      const input = await signIn();
      companyTransfersOn = false;
      const signed = await rpc("workspaceFiles.createDownloadUrl", input);
      expect(signed.ok).toBe(true);
      const downloaded = await app.handler(new Request(base + signed.result!.relativeUrl));
      expect(await downloaded.text()).toBe("company work");
    } finally {
      reset();
    }
  });

  it("refuses at signing and at use on a machine the company provides", async () => {
    try {
      const input = await signIn();
      process.env.BANNERET_POOL_HOST_ID = "pool-host-1";
      const signed = await rpc("workspaceFiles.createDownloadUrl", input);
      expect(signed.ok).toBe(true);
      companyTransfersOn = false;
      expect(await rpc("workspaceFiles.createDownloadUrl", input)).toEqual({
        ok: false,
        failure: "feature_unavailable",
      });
      expect((await app.handler(new Request(base + signed.result!.relativeUrl))).status).toBe(403);
    } finally {
      reset();
    }
  });

  // One link per way upstream's asset route serves a file from disk.
  const assetLinks = async (root: string) => {
    for (const name of ["shot.png", "page.html", "page.css"]) {
      NodeFS.writeFileSync(NodePath.join(root, name), name);
    }
    const sign = async (resource: AssetResource) => {
      const signed = await app.handler(
        new Request(base + "/test-asset-url", {
          method: "POST",
          body: JSON.stringify({ resource, workspaceRoot: root }),
        }),
      );
      return ((await signed.json()) as { relativeUrl: string }).relativeUrl;
    };
    const threadId = ThreadId.make("asset-thread");
    const page = await sign({ _tag: "workspace-file", threadId, path: "page.html" });
    return {
      download: await sign({
        _tag: "draft-workspace-file",
        cwd: root,
        path: "shot.png",
        disposition: "attachment",
      }),
      inlineMediaFile: await sign({
        _tag: "media-file",
        threadId,
        path: NodePath.join(root, "shot.png"),
      }),
      workspaceFile: await sign({ _tag: "workspace-file", threadId, path: "shot.png" }),
      page,
      pageStylesheet: page.replace(/page\.html$/, "page.css"),
    };
  };
  const statuses = async (links: Record<string, string>) =>
    Object.fromEntries(
      await Promise.all(
        Object.entries(links).map(async ([name, url]) => {
          const response = await app.handler(new Request(base + url));
          await response.arrayBuffer();
          return [name, response.status] as const;
        }),
      ),
    );
  const every = (status: number) => ({
    download: status,
    inlineMediaFile: status,
    workspaceFile: status,
    page: status,
    pageStylesheet: status,
  });

  it("covers upstream's asset links, downloads and previews alike", async () => {
    try {
      const { cwd: root } = await signIn();
      const company = await assetLinks(root);
      process.env.BANNERET_POOL_HOST_ID = "pool-host-1";
      expect(await statuses(company)).toEqual(every(200));
      companyTransfersOn = false;
      expect(await statuses(company)).toEqual(every(403));
      const locked = await app.handler(new Request(base + company.download));
      expect(await locked.json()).toEqual({ reason: "company_locked" });
      // A file that is gone reads as missing, not as locked.
      NodeFS.rmSync(NodePath.join(root, "shot.png"));
      expect((await app.handler(new Request(base + company.download))).status).toBe(404);
      NodeFS.writeFileSync(NodePath.join(root, "shot.png"), "shot.png");
      Reflect.deleteProperty(process.env, "BANNERET_POOL_HOST_ID");
      expect(await statuses(company)).toEqual(every(200));
    } finally {
      reset();
    }
  });

  it("covers text previews read over RPC", async () => {
    try {
      const { cwd: root, relativePath } = await signIn();
      companyTransfersOn = false;
      expect(await read(root, relativePath)).toEqual({ contents: "company work" });
      process.env.BANNERET_POOL_HOST_ID = "pool-host-1";
      expect(await read(root, relativePath)).toEqual({ error: "WorkspaceFileLockedError" });
      // A file that is gone fails as it always did, not as locked.
      expect(await read(root, "missing.txt")).toEqual({
        error: "WorkspaceFileSystemOperationError",
      });
      companyTransfersOn = true;
      expect(await read(root, relativePath)).toEqual({ contents: "company work" });
    } finally {
      reset();
    }
  });

  it("covers every file on a company machine with the host company's lock", async () => {
    try {
      const { cwd: companyProject } = await signIn();
      defaultRoot = folder();
      const outside = folder();
      const roots = [companyProject, defaultRoot, outside];
      const links = await Promise.all(roots.map(assetLinks));
      const sign = (root: string) =>
        rpc("workspaceFiles.createDownloadUrl", { cwd: root, relativePath: "shot.png" });
      process.env.BANNERET_POOL_HOST_ID = "pool-host-1";
      const signed = await Promise.all(roots.map(sign));
      expect(signed.map((reply) => reply.ok)).toEqual([true, true, true]);

      // The person's own switch hides the transfer actions, never their own files.
      transfersOn = false;
      expect((await sign(defaultRoot)).failure).toBe("feature_unavailable");
      expect(await statuses(links[1]!)).toEqual(every(200));
      expect(await read(defaultRoot, "shot.png")).toEqual({ contents: "shot.png" });
      transfersOn = true;

      // A copy of a company file is as locked as the original, wherever it was put.
      hostUnlocked = false;
      for (const [index, root] of roots.entries()) {
        expect(await statuses(links[index]!)).toEqual(every(403));
        expect(await read(root, "shot.png")).toEqual({ error: "WorkspaceFileLockedError" });
        expect((await sign(root)).failure).toBe("feature_unavailable");
        const redeemed = await app.handler(new Request(base + signed[index]!.result!.relativeUrl));
        expect(redeemed.status).toBe(403);
      }

      // The person's own machine is as it was.
      Reflect.deleteProperty(process.env, "BANNERET_POOL_HOST_ID");
      for (const [index, root] of roots.entries()) {
        expect(await statuses(links[index]!)).toEqual(every(200));
        expect(await read(root, "shot.png")).toEqual({ contents: "shot.png" });
        expect((await sign(root)).ok).toBe(true);
      }
    } finally {
      reset();
    }
  });

  it.each(["pool.host", "a".repeat(65)])(
    "never treats a machine with the malformed pool host ID %s as the person's own",
    async (id) => {
      try {
        const company = await assetLinks((await signIn()).cwd);
        process.env.BANNERET_POOL_HOST_ID = id;
        companyTransfersOn = false;
        expect(await statuses(company)).toEqual(every(403));
      } finally {
        reset();
      }
    },
  );
});

it("refuses recursive operations through a parent with transfers enabled", async () => {
  const relativePath = "mixed";
  write("mixed/allowed.txt", "Personal");
  write("mixed/nested/company/keep.txt", "Company checkout");
  companyRoot = NodeFS.realpathSync(NodePath.join(cwd, "mixed/nested/company"));
  const registered = await app.handler(new Request(base + "/test-workspaces", { method: "POST" }));
  expect(registered.status).toBe(204);
  const sign = () => rpc("workspaceFiles.createDownloadUrl", { relativePath });
  const signed = await sign();
  expect(signed.ok).toBe(true);
  const download = () => app.handler(new Request(base + signed.result!.relativeUrl));
  try {
    companyTransfersOn = false;
    expect((await sign()).failure).toBe("feature_unavailable");
    const denied = await download();
    expect(denied.status).toBe(403);
    expect(await denied.text()).toContain("Company checkout");
    expect(
      (await rpc("workspaceFiles.move", { fromPath: relativePath, toPath: "relocated" })).failure,
    ).toBe("feature_unavailable");
    expect((await rpc("workspaceFiles.delete", { relativePath })).failure).toBe(
      "feature_unavailable",
    );
    expect(read("mixed/allowed.txt")).toBe("Personal");
    expect(read("mixed/nested/company/keep.txt")).toBe("Company checkout");
    expect(exists("relocated")).toBe(false);

    companyTransfersOn = true;
    const allowed = await download();
    expect(allowed.status).toBe(200);
    expect(
      unzip(Buffer.from(await allowed.arrayBuffer())).get("mixed/nested/company/keep.txt"),
    ).toBe("Company checkout");
  } finally {
    companyTransfersOn = true;
    companyRoot = undefined;
    NodeFS.rmSync(NodePath.join(cwd, relativePath), { recursive: true, force: true });
  }
});

describe("WorkspaceFiles", () => {
  it("creates, renames, moves and deletes entries", async () => {
    write("notes.txt", "hello");
    expect((await rpc("workspaceFiles.makeDirectory", { relativePath: "docs" })).ok).toBe(true);
    expect((await rpc("workspaceFiles.makeDirectory", { relativePath: "docs" })).failure).toBe(
      "exists",
    );

    expect(
      (await rpc("workspaceFiles.move", { fromPath: "notes.txt", toPath: "readme.txt" })).ok,
    ).toBe(true);
    expect(read("readme.txt")).toBe("hello");
    expect(
      (await rpc("workspaceFiles.move", { fromPath: "readme.txt", toPath: "docs/readme.txt" })).ok,
    ).toBe(true);
    expect(read("docs/readme.txt")).toBe("hello");

    write("other.txt", "x");
    expect(
      (await rpc("workspaceFiles.move", { fromPath: "other.txt", toPath: "docs/readme.txt" }))
        .failure,
    ).toBe("exists");
    expect(
      (await rpc("workspaceFiles.move", { fromPath: "docs", toPath: "docs/inner/docs" })).failure,
    ).toBe("invalid");

    expect((await rpc("workspaceFiles.delete", { relativePath: "docs" })).ok).toBe(true);
    expect(exists("docs")).toBe(false);
    expect((await rpc("workspaceFiles.delete", { relativePath: "docs" })).failure).toBe(
      "not_found",
    );
  });

  it("refuses paths outside the workspace and inside .git", async () => {
    write(".git/config", "[core]");
    expect((await rpc("workspaceFiles.delete", { relativePath: "../outside.txt" })).failure).toBe(
      "invalid",
    );
    expect((await rpc("workspaceFiles.delete", { relativePath: ".git/config" })).failure).toBe(
      "outside_workspace",
    );
    expect(
      (await rpc("workspaceFiles.move", { fromPath: "other.txt", toPath: ".git/hooks/x" })).failure,
    ).toBe("outside_workspace");
    expect(read(".git/config")).toBe("[core]");
  });

  it("uploads through a signed URL, refusing to replace unless asked", async () => {
    const upload = async (relativePath: string, body: string, overwrite: boolean) => {
      const signed = await rpc("workspaceFiles.createUploadUrl", {
        relativePath,
        sizeBytes: Buffer.byteLength(body),
        overwrite,
      });
      if (!signed.ok) return signed.failure;
      const response = await app.handler(
        new Request(`${base}${signed.result!.relativeUrl}`, { method: "POST", body }),
      );
      return response.status;
    };
    expect(await upload("incoming/deep/file.bin", "first", false)).toBe(204);
    expect(read("incoming/deep/file.bin")).toBe("first");
    expect(await upload("incoming/deep/file.bin", "second", false)).toBe("exists");
    expect(await upload("incoming/deep/file.bin", "second", true)).toBe(204);
    expect(read("incoming/deep/file.bin")).toBe("second");
    expect(NodeFS.readdirSync(NodePath.join(cwd, "incoming/deep"))).toEqual(["file.bin"]);

    const forged = await app.handler(
      new Request(`${base}/api/workspace-files/upload/e30.bad`, { method: "POST", body: "x" }),
    );
    expect(forged.status).toBe(404);
  });

  it("downloads a file as is and a folder as a zip", async () => {
    write("pkg/src/index.ts", "export const value = 1;\n".repeat(50));
    write("pkg/README.md", "# pkg");
    write("pkg/.git/HEAD", "ref: refs/heads/main");
    NodeFS.mkdirSync(NodePath.join(cwd, "pkg/empty"));

    const file = await rpc("workspaceFiles.createDownloadUrl", { relativePath: "pkg/README.md" });
    const fileResponse = await app.handler(new Request(`${base}${file.result!.relativeUrl}`));
    expect(fileResponse.headers.get("content-disposition")).toContain('filename="README.md"');
    expect(await fileResponse.text()).toBe("# pkg");

    const folder = await rpc("workspaceFiles.createDownloadUrl", { relativePath: "pkg" });
    expect(folder.result!.fileName).toBe("pkg.zip");
    const zipResponse = await app.handler(new Request(`${base}${folder.result!.relativeUrl}`));
    expect(zipResponse.headers.get("content-type")).toBe("application/zip");
    const entries = unzip(Buffer.from(await zipResponse.arrayBuffer()));
    expect([...entries.keys()].toSorted()).toEqual([
      "pkg/",
      "pkg/README.md",
      "pkg/empty/",
      "pkg/src/",
      "pkg/src/index.ts",
    ]);
    expect(entries.get("pkg/src/index.ts")).toBe("export const value = 1;\n".repeat(50));
  });
});
