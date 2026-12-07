import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ClaudeSettings, ProviderInstanceId } from "@t3tools/contracts";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createModelSelection } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { expect } from "vite-plus/test";

import { ServerConfig } from "../../config.ts";
import {
  SYNTHETIC_CLAUDE_MODEL_CATALOG,
  SYNTHETIC_CLAUDE_STANDARD_MODEL,
} from "../../provider/ClaudeModelCatalog.testFixtures.ts";
import { makeClaudeTextGeneration } from "../../textGeneration/ClaudeTextGeneration.ts";
import { EphemeralTextGeneration } from "./EphemeralTextGeneration.ts";

const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);
const layer = ServerConfig.layerTest(process.cwd(), { prefix: "managed-claude-draft-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

it.effect.each([true, false])(
  "uses managed MCP config without a persistent retry (ephemeral flag supported: %s)",
  (supportsEphemeral) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const environment = yield* HostProcess.Environment;
      const root = yield* fs.makeTempDirectoryScoped();
      const home = path.join(root, "claude-home");
      yield* fs.makeDirectory(home);
      const bin = path.join(root, "bin");
      writeFakeCli({
        directory: bin,
        name: "claude",
        platform,
        source: `
        const args = process.argv.slice(2);
        const ephemeral = args.includes("--no-session-persistence");
        if (args.includes("--strict-mcp-config") || (${supportsEphemeral} && !ephemeral)) {
          process.stderr.write("Managed MCP requires ephemeral execution without strict MCP config");
          process.exit(1);
        }
        if (!${supportsEphemeral} && ephemeral) {
          process.stderr.write("error: unknown option '--no-session-persistence'");
          process.exit(1);
        }
        process.stdin.resume();
        process.stdin.on("end", () => {
          process.stdout.write(JSON.stringify({ structured_output: { text: "Draft text" } }));
        });
      `,
      });
      const textGeneration = yield* makeClaudeTextGeneration(
        decodeClaudeSettings({ homePath: home }),
        {
          ...environment,
          PATH: bin + (platform === "win32" ? ";" : ":") + (environment.PATH ?? ""),
        },
        Effect.succeed(SYNTHETIC_CLAUDE_MODEL_CATALOG),
      );
      const draft = textGeneration.runStructured!({
        operation: "generateThreadTitle",
        cwd: root,
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          SYNTHETIC_CLAUDE_STANDARD_MODEL,
        ),
        prompt: "Draft a description.",
        outputSchema: Schema.Struct({ text: Schema.String }),
      }).pipe(
        Effect.provideService(EphemeralTextGeneration, true),
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          exists: (file) =>
            file.endsWith("managed-mcp.json") ? Effect.succeed(true) : fs.exists(file),
        }),
      );
      if (supportsEphemeral) {
        expect(yield* draft).toEqual({ text: "Draft text" });
      } else {
        expect((yield* Effect.flip(draft)).message).toContain("--no-session-persistence");
      }
    }).pipe(Effect.provide(layer)),
);
