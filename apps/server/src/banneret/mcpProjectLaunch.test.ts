// An agent's t3_thread_launch into a registered project on a machine where a company claims a
// repository, from a thread there or from a linked machine.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import { ProcessRunner, layer as processRunnerLayer } from "../processRunner.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { prepareMcpThreadLaunch } from "./mcpProjectLaunch.ts";
import { moveProjectToWorkspace } from "./projectWorkspace.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import { projectPathKey } from "./relay/Facts.ts";
import { WorkspacePolicySource } from "./workspacePolicy.ts";
import { list, put } from "./Workspaces.ts";

const environmentId = EnvironmentId.make("local");
const scope = {
  environmentId,
  thread: {
    threadId: ThreadId.make("orchestrator"),
    providerSessionId: "provider-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
};
const claimedRepo = "repo:github.com/example/company";
const projectId = ProjectId.make("project");

const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "mcp-launch-" }).pipe(
  Layer.provideMerge(
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: () => Effect.succeed(false),
    }),
  ),
  // No remote to name, which is all the shared resolver says for it.
  Layer.provideMerge(
    Layer.mock(ProjectEnrichmentService)({
      readRepositoryIdentity: () => Effect.succeed(null),
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const company = (projectKeys: ReadonlyArray<string>) =>
  put({
    workspaces: [
      {
        id: "company",
        name: "Company",
        kind: "enterprise",
        projectKeys,
        relay: { origin: "https://company.example", displayName: "Company" },
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ],
  });

// A linked machine's delegate_task arrives as a client call with no thread, and t3_project_create
// gives a project an `mcp:` id and no folder claim.
const linkedMachine = {
  environmentId,
  thread: undefined,
  client: {
    sessionId: "linked-session",
    label: "Laptop",
    access: "full-access" as const,
    linked: true,
  },
};
const createdThere = ProjectId.make("mcp:client:linked-session:created");

const projectAt = (workspaceRoot: string | undefined, id = projectId) =>
  Layer.mock(ProjectService)({
    getShell: () =>
      Effect.succeed(
        workspaceRoot === undefined
          ? Option.none()
          : Option.some({
              id,
              title: "New app",
              workspaceRoot,
              repositoryIdentity: null,
            } as never),
      ),
  });

const launch = (
  workspaceRoot: string | undefined,
  from: Parameters<typeof prepareMcpThreadLaunch>[1] = scope,
  target = projectId,
) =>
  prepareMcpThreadLaunch(undefined, from, target).pipe(
    Effect.provide(projectAt(workspaceRoot, target)),
  );

const folder = Effect.flatMap(FileSystem.FileSystem, (fs) =>
  fs.makeTempDirectoryScoped({ prefix: "mcp-launch-project-" }),
);

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(ProcessRunner, (runner) =>
    runner.run({ command: "git", args: ["-C", cwd, ...args] }),
  ).pipe(Effect.provide(processRunnerLayer));

it.live("launches into a new project that has no Git remote", () =>
  Effect.gen(function* () {
    yield* company([claimedRepo]);
    const root = yield* folder;
    yield* git(root, ["init", "--quiet"]);
    expect(yield* launch(root)).toHaveProperty("launchThread");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("a linked machine launches into a project it created there with no Git remote", () =>
  Effect.gen(function* () {
    yield* company([claimedRepo]);
    const root = yield* folder;
    yield* git(root, ["init", "--quiet"]);
    expect(yield* launch(root, linkedMachine, createdThere)).toHaveProperty("launchThread");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

const cloneOf = (repository: string) =>
  Layer.mock(ProjectEnrichmentService)({
    readRepositoryIdentity: () =>
      Effect.succeed({
        canonicalKey: `github.com/example/${repository}`,
        locator: {
          source: "git-remote" as const,
          remoteName: "origin",
          remoteUrl: `https://github.com/example/${repository}.git`,
        },
      }),
  });

it.live("a linked machine launches into a clone it created there that nobody claims", () =>
  Effect.gen(function* () {
    yield* company([claimedRepo]);
    const prepared = launch(yield* folder, linkedMachine, createdThere);
    expect(yield* prepared.pipe(Effect.provide(cloneOf("other")))).toHaveProperty("launchThread");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("refuses a new clone of a company's repository until its folder is assigned", () =>
  Effect.gen(function* () {
    yield* company([claimedRepo]);
    const prepared = launch(yield* folder, linkedMachine, createdThere);
    const failure = yield* Effect.flip(prepared.pipe(Effect.provide(cloneOf("company"))));
    expect(failure.message).toContain("a company claims its repository but not this folder");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("launches into a project whose folder is not a Git repository", () =>
  Effect.gen(function* () {
    yield* company([claimedRepo]);
    expect(yield* launch(yield* folder)).toHaveProperty("launchThread");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("says that a remote it cannot identify leaves the owner unknown", () =>
  Effect.gen(function* () {
    yield* company([claimedRepo]);
    const root = yield* folder;
    yield* git(root, ["init", "--quiet"]);
    yield* git(root, ["remote", "add", "origin", "/somewhere/else.git"]);
    const failure = yield* Effect.flip(launch(root));
    expect(failure.message).toContain("Could not read the Git remote");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("says when the project does not exist", () =>
  Effect.gen(function* () {
    yield* company([claimedRepo]);
    const failure = yield* Effect.flip(launch(undefined));
    expect(failure.message).toBe("There is no project with id project on this machine.");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("names the company whose relay did not confirm membership", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    yield* company([projectPathKey(environmentId, root)]);
    const failure = yield* Effect.flip(launch(root));
    expect(failure.message).toContain("Could not confirm with Company's relay");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

// Moving a clone of the company's repository, whose other checkout is on another machine.
const otherMachine = "path:other:/srv/company";
const move = (root: string, workspace: string, shareWithCompany = false) =>
  moveProjectToWorkspace({ environmentId, projectId, workspace, shareWithCompany }).pipe(
    Effect.provide(
      Layer.mergeAll(
        projectAt(root),
        cloneOf("company"),
        // The relay confirms no membership.
        Layer.mock(BanneretEnrolment)({ relay: () => Effect.undefined }),
      ),
    ),
  );
const side = put({
  workspaces: [
    {
      id: "side",
      name: "Side",
      kind: "solo",
      projectKeys: [],
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ],
});
const claimsOfAll = Effect.map(list(), ({ workspaces }) =>
  Object.fromEntries(workspaces.map((workspace) => [workspace.id, workspace.projectKeys])),
);

it.live("moving an unclear clone to Default lets agents launch there, and moves nothing else", () =>
  Effect.gen(function* () {
    yield* company([otherMachine, claimedRepo]);
    const root = yield* folder;
    expect(yield* move(root, "default")).toEqual({
      from: "unclear",
      to: "Default",
      changed: true,
    });
    expect(yield* launch(root).pipe(Effect.provide(cloneOf("company")))).toHaveProperty(
      "launchThread",
    );
    expect(yield* claimsOfAll).toEqual({ company: [otherMachine, claimedRepo] });
    expect((yield* move(root, "Default")).changed).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("takes a folder a company holds back to Default", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const own = projectPathKey(environmentId, root);
    yield* company([own, otherMachine, claimedRepo]);
    expect(yield* move(root, "Personal")).toMatchObject({ from: "Company", to: "Default" });
    expect(yield* claimsOfAll).toEqual({ company: [otherMachine, claimedRepo] });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("moves a folder into a Solo workspace by its own claim", () =>
  Effect.gen(function* () {
    yield* side;
    const root = yield* folder;
    expect(yield* move(root, "Side")).toMatchObject({ from: "Default", to: "Side" });
    expect(yield* claimsOfAll).toEqual({ side: [projectPathKey(environmentId, root)] });
    expect(yield* move(root, "Default")).toMatchObject({ from: "Side", to: "Default" });
    expect(yield* claimsOfAll).toEqual({ side: [] });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("shares a project with a company only when asked to, and only as its member", () =>
  Effect.gen(function* () {
    yield* company([claimedRepo]);
    const root = yield* folder;
    expect((yield* Effect.flip(move(root, "Company"))).message).toContain("--share-with-company");
    expect((yield* Effect.flip(move(root, "company", true))).message).toContain("still a member");
    expect(yield* claimsOfAll).toEqual({ company: [claimedRepo] });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("will not move a company repository's folder into a Solo workspace", () =>
  Effect.gen(function* () {
    yield* company([otherMachine, claimedRepo]);
    yield* side;
    const failure = yield* Effect.flip(move(yield* folder, "Side"));
    expect(failure.message).toContain("Company claims this project's repository");
    expect(failure.message).toContain("It can move to Default.");
    expect(yield* claimsOfAll).toEqual({ company: [otherMachine, claimedRepo], side: [] });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("leaves moves to the person where a company asks for device confirmation", () =>
  Effect.gen(function* () {
    yield* company([claimedRepo]);
    const failure = yield* Effect.flip(
      move(yield* folder, "Default").pipe(
        Effect.provideService(WorkspacePolicySource, () => ({ deviceConfirmation: true })),
      ),
    );
    expect(failure.message).toContain("device confirmation");
    expect(yield* claimsOfAll).toEqual({ company: [claimedRepo] });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
