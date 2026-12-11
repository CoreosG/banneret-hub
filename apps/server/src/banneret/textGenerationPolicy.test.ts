import { expect, it } from "@effect/vitest";
import {
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { installMachinePolicyGate } from "./machinePolicyGate.ts";

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CODEX = ProviderInstanceId.make("codex");
const API = ProviderInstanceId.make("openrouter");

/** A ready agent that notes each commit message it is asked to write. */
const agent = (instanceId: ProviderInstanceId, asked: string[]): ProviderInstance => {
  const driver = ProviderDriverKind.make(instanceId);
  return {
    instanceId,
    driverKind: driver,
    continuationIdentity: { driverKind: driver, continuationKey: instanceId },
    displayName: undefined,
    enabled: true,
    snapshot: {
      getSnapshot: Effect.succeed<ServerProvider>({
        instanceId,
        driver,
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        version: null,
        checkedAt: "1970-01-01T00:00:00Z",
        models: [],
        slashCommands: [],
        skills: [],
      }),
    } as ProviderInstance["snapshot"],
    orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
    textGeneration: TextGeneration.TextGeneration.of({
      generateCommitMessage: () =>
        Effect.sync(() => {
          asked.push(instanceId);
          return { subject: "Change", body: "" };
        }),
      generatePrContent: () => Effect.die("unused"),
      generateBranchName: () => Effect.die("unused"),
      generateThreadTitle: () => Effect.die("unused"),
      generateReviewGuide: () => Effect.die("unused"),
      generateTranscriptionPostProcessing: () => Effect.die("unused"),
    }),
  };
};

/** Writes a commit message with `selected`, under a policy that refuses `refused`. */
const commitMessage = (selected: ProviderInstanceId, refused: ReadonlyArray<ProviderInstanceId>) =>
  Effect.gen(function* () {
    const asked: string[] = [];
    yield* installMachinePolicyGate({
      turn: () => Effect.succeed(null),
      layoutCommands: () => Effect.succeed(null),
      workspace: () => Effect.die("unused"),
      text: () => Effect.succeed((id) => (refused.includes(id) ? `Acme refuses ${id}.` : null)),
    });
    const instances = [agent(CLAUDE, asked), agent(CODEX, asked)];
    const service = yield* TextGeneration.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
            listInstances: Effect.succeed(instances),
            getInstance: (id) =>
              Effect.succeed(instances.find((instance) => instance.instanceId === id)),
          }),
          ServerSettings.layerTest({}),
          // A model API, which would get the diff without any agent.
          Layer.mock(TextGenerators.TextGenerators)({
            runner: (id) =>
              Effect.succeed(id === API ? () => Effect.die("the model API was called") : undefined),
          }),
          Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({}),
          ProviderInstallationGate.layer,
        ),
      ),
    );
    const modelSelection: ModelSelection = { instanceId: selected, model: "any" };
    const error = yield* service
      .generateCommitMessage({
        cwd: "/tmp",
        branch: "main",
        stagedSummary: "M file",
        stagedPatch: "+line",
        modelSelection,
        projectId: ProjectId.make("project"),
      })
      .pipe(
        Effect.as(null),
        Effect.catch((failure) => Effect.succeed(failure.detail)),
      );
    return { asked, error };
  }).pipe(Effect.scoped);

it.effect("sends the diff only to a provider the company's policy allows", () =>
  Effect.gen(function* () {
    expect(yield* commitMessage(CLAUDE, [])).toEqual({ asked: [CLAUDE], error: null });
    expect(yield* commitMessage(CLAUDE, [CLAUDE])).toEqual({ asked: [CODEX], error: null });
    expect(yield* commitMessage(API, [API])).toEqual({ asked: [expect.any(String)], error: null });
    expect(yield* commitMessage(CLAUDE, [CLAUDE, CODEX])).toEqual({
      asked: [],
      error: `Acme refuses ${CLAUDE}.`,
    });
  }),
);
