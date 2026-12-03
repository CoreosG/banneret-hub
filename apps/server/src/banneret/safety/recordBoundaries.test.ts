import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, live } from "@effect/vitest";
import {
  DEFAULT_TERMINAL_ID,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as NodeUtil from "node:util";

import { ServerConfig } from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as ServerLogger from "../../serverLogger.ts";
import * as TerminalManager from "../../terminal/Manager.ts";
import { LocalSecretPolicy } from "./localSecretPolicy.ts";
import { compileSecretPatterns } from "./secretScan.ts";
import { makeToolActivityRedactor } from "./toolActivitySecrets.ts";

it.layer(NodeServices.layer)("record redaction boundaries", (it) => {
  const token = ["gh", "p_", "Z".repeat(36)].join("");

  it.effect.each([
    {
      type: "approval_request",
      requestId: RuntimeRequestId.make("request"),
      requestKind: "command",
      prompt: token,
    },
    { type: "command_execution", input: token, output: token },
    { type: "file_change", fileName: token, diffStr: token },
    { type: "dynamic_tool", toolName: "read", input: { path: token } },
  ] satisfies ReadonlyArray<Partial<OrchestrationV2TurnItem>>)(
    "masks all strings in $type activity",
    (activity) =>
      Effect.gen(function* () {
        const redact = yield* makeToolActivityRedactor;
        const item = redact.item({
          id: TurnItemId.make("item"),
          threadId: ThreadId.make("thread"),
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          parentItemId: null,
          nativeItemRef: null,
          ordinal: 1,
          status: "running",
          title: `read ${token}`,
          startedAt: null,
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(0),
          ...activity,
        });
        assert.isDefined(item);
        assert.strictEqual(item?.type, activity.type);
        assert.strictEqual(item?.title, "read [redacted]");
        assert.notInclude(JSON.stringify(item), token);
      }),
  );

  live("masks a match that starts in the persisted terminal window", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const input = {
        cwd: dir,
        threadId: ThreadId.make("terminal"),
        terminalId: DEFAULT_TERMINAL_ID,
      };
      const writes = yield* Queue.unbounded<string>();
      const [prefix, suffix] = ["FIX", "TURE"];
      const policy = yield* LocalSecretPolicy;
      const scanner = compileSecretPatterns([
        { id: "split", pattern: prefix + suffix, ignoreCase: false },
      ]);
      policy.register(() => scanner);
      let onData = (_data: string) => {};
      const manager = yield* TerminalManager.makeWithOptions({
        logsDir: dir,
        historyByteLimit: 12,
        shellResolver: () => "/bin/sh",
        foregroundProcessGroup: () => Effect.succeed(null),
        ptyAdapter: {
          spawn: () =>
            Effect.succeed({
              pid: 9000,
              write() {},
              resize() {},
              kill() {},
              onData(callback) {
                onData = callback;
                return () => {};
              },
              onExit() {
                return () => {};
              },
            }),
        },
      }).pipe(
        Effect.provide(ProcessRunner.layer),
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          writeFileString: (file, data, options) =>
            fs
              .writeFileString(file, data, options)
              .pipe(Effect.tap(() => (data === "" ? Effect.void : Queue.offer(writes, file)))),
        }),
      );
      yield* manager.open(input);
      onData("a".repeat(9) + prefix);
      const file = yield* Queue.take(writes);
      assert.include(yield* fs.readFileString(file), prefix);
      onData(suffix + "b".repeat(6));
      yield* Queue.take(writes);
      const contents = yield* fs.readFileString(file);
      assert.notInclude(contents, prefix + suffix);
      assert.include(contents, "[redacted]");
    }).pipe(Effect.provide(Layer.mergeAll(LocalSecretPolicy.layer, NodeServices.layer))),
  );

  it.effect("masks existing document sidecars under the current policy on every lookup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const doc = path.join(dir, "attachment.docx");
      const sidecar = doc + ".txt";
      const documentText = yield* DocumentText.DocumentText;
      const policy = yield* LocalSecretPolicy;
      const companyToken = ["company", "-fixture-", "X".repeat(12)].join("");
      yield* fs.writeFileString(doc, "unused original");
      yield* fs.writeFileString(sidecar, `legacy ${token} ${companyToken}`);

      assert.strictEqual(yield* documentText.ensure(doc), sidecar);
      assert.strictEqual(yield* fs.readFileString(sidecar), `legacy [redacted] ${companyToken}`);
      policy.register(() =>
        compileSecretPatterns([{ id: "company", pattern: companyToken, ignoreCase: false }]),
      );
      assert.strictEqual(yield* documentText.ensure(doc), sidecar);
      assert.strictEqual(yield* fs.readFileString(sidecar), "legacy [redacted] [redacted]");
      yield* fs.writeFileString(sidecar, companyToken);
      assert.strictEqual(yield* DocumentText.resolveExtractedTextPath(doc), sidecar);
      assert.strictEqual(yield* fs.readFileString(sidecar), "[redacted]");
    }).pipe(Effect.provide(DocumentText.layer.pipe(Layer.provideMerge(LocalSecretPolicy.layer)))),
  );

  it.effect("evicts an extracted text sidecar over the match budget", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const doc = path.join(dir, "attachment.docx");
      const sidecar = doc + ".txt";
      yield* fs.writeFileString(doc, "unused original");
      yield* fs.writeFileString(sidecar, `${token} `.repeat(4097));

      assert.isUndefined(yield* DocumentText.resolveExtractedTextPath(doc));
      assert.isFalse(yield* fs.exists(sidecar));
    }),
  );

  it.effect.each(["http/json", "http/protobuf"] as const)(
    "masks formatted console output and serialized %s logs",
    (protocol) =>
      Effect.gen(function* () {
        const password = ["fixture", "value", "X".repeat(12)].join("-");
        const { printed, exported } = yield* captureLogs(
          Effect.logWarning(
            `stderr ${token}`,
            { password },
            { nested: [{ uri: `https://example.test/${token}` }] },
            Cause.die(new Error(`error ${token}`)),
          ).pipe(Effect.annotateLogs({ annotation: `annotation ${token}` })),
          protocol,
        );
        for (const [sink, entries] of [
          ["console", printed],
          ["OTLP", exported],
        ] as const) {
          const output = entries.join("\n");
          assert.notInclude(output, token, sink);
          assert.notInclude(output, password, sink);
          assert.include(output, "stderr [redacted]", sink);
          assert.include(output, "annotation [redacted]", sink);
        }
        if (protocol === "http/json") {
          for (const payload of exported) assert.doesNotThrow(() => JSON.parse(payload));
        }
      }),
  );

  it.effect("withholds log output above the scanner budget", () =>
    Effect.gen(function* () {
      const oversized = "fixture-oversized-" + "x".repeat(1024 * 1024);
      const tooManyMatches = `${token} `.repeat(4097);
      const withheld = "[log line withheld: too large to check]";
      for (const message of [oversized, tooManyMatches]) {
        const { printed, exported } = yield* captureLogs(Effect.logWarning(message), "http/json");
        assert.deepEqual(printed, [withheld]);
        const body = exported.join("\n");
        assert.include(body, withheld);
        assert.notInclude(body, "fixture-oversized-");
        assert.notInclude(body, token);
      }
    }),
  );
});

function captureLogs(program: Effect.Effect<void>, protocol: "http/json" | "http/protobuf") {
  return Effect.gen(function* () {
    const printed: Array<string> = [];
    const exported: Array<string> = [];
    const testConsole = {
      ...globalThis.console,
      log: (...args: ReadonlyArray<unknown>) => {
        printed.push(NodeUtil.format(...args));
      },
    };
    const config = Layer.effect(
      ServerConfig,
      Effect.map(ServerConfig, (config) => ({
        ...config,
        logLevel: "Info" as const,
        otlpLogsUrl: "https://collector.example.com/v1/logs",
        otlpLogsExport: { ...config.otlpLogsExport, protocol },
      })),
    ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "records-log-test-" })));
    const collector = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() => {
          if (request.body._tag === "Uint8Array")
            exported.push(new TextDecoder().decode(request.body.body));
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 200 }));
        }),
      ),
    );
    yield* program.pipe(
      Effect.provide(ServerLogger.layer.pipe(Layer.provide(config), Layer.provide(collector))),
      Effect.provideService(Console.Console, testConsole),
    );
    return { printed, exported };
  });
}
