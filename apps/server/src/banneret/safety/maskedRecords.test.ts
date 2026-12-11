import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ContextHandoffId,
  EventId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { MCP_APP_MIME_TYPE } from "@t3tools/shared/mcpApp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { snapshotMcpApp } from "../../mcpApps/McpAppSnapshot.ts";
import { chatClient } from "../chat/AgentChat.ts";
import {
  LocalSecretPolicy,
  MASKED_NOTE,
  sentMessageSecretNotice,
  UNCHECKED_NOTICE,
  WITHHELD_NOTICE,
} from "./localSecretPolicy.ts";
import { builtInSecrets, compileSecretPatterns } from "./secretScan.ts";
import { makeToolActivityRedactor } from "./toolActivitySecrets.ts";

// Built from parts, so a patch of this file matches no pattern. None of these is a real secret.
const token = ["gh", "p_", "Z".repeat(36)].join("");
// The shape of an old test id that reads as a name and a value.
const oldTestId = ["turn-item:sec", "ret:promoted"].join("");
// Matches only once JSON has written the newline as a backslash and a letter.
const escapedOnly = ["tok", "en:\n[redacted]-in-the-patch"].join("");

const base = {
  id: TurnItemId.make("item"),
  threadId: ThreadId.make("thread"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  parentItemId: null,
  nativeItemRef: null,
  ordinal: 1,
  status: "completed",
  title: null,
  startedAt: null,
  completedAt: null,
  updatedAt: DateTime.makeUnsafe(0),
} as const;

const reply = (text: string, streaming = false): OrchestrationV2TurnItem => ({
  ...base,
  type: "assistant_message",
  messageId: MessageId.make("message"),
  text,
  streaming,
});

const redacted = (item: OrchestrationV2TurnItem) =>
  Effect.map(makeToolActivityRedactor, (redact) => redact.item(item));

const textOf = (item: OrchestrationV2TurnItem) => ("text" in item ? item.text : undefined);

describe("records with something that looks like a secret", () => {
  it.effect("keeps an agent reply that quotes a patch, masked, with a line that says so", () =>
    Effect.gen(function* () {
      const item = yield* redacted(
        reply(`Here is the patch.\n-  const card = "${oldTestId}";\n+  done`),
      );
      assert.strictEqual(item.type, "assistant_message");
      assert.strictEqual(
        textOf(item),
        `Here is the patch.\n-  const card = "turn-item:[redacted]";\n+  done\n\n${MASKED_NOTE}`,
      );
    }),
  );

  it.effect("masks only the part that matches in the stored form", () =>
    Effect.gen(function* () {
      assert.isFalse(builtInSecrets.has({ text: escapedOnly }));
      const item = yield* redacted(reply(`Before the match. ${escapedOnly} After it.`));
      assert.strictEqual(textOf(item), `Before the match. [redacted] After it.\n\n${MASKED_NOTE}`);
    }),
  );

  it.effect("keeps a sent message, masked, with the line", () =>
    Effect.gen(function* () {
      const item = yield* redacted({
        ...base,
        type: "user_message",
        createdBy: "agent",
        creationSource: "mcp",
        messageId: MessageId.make("message"),
        inputIntent: "turn_start",
        text: `Use ${token} to push.`,
        attachments: [],
      });
      assert.strictEqual(item.type, "user_message");
      assert.strictEqual(textOf(item), `Use [redacted] to push.\n\n${MASKED_NOTE}`);
    }),
  );

  it.effect("masks the summary of handed-over history shown in the thread", () =>
    Effect.gen(function* () {
      const item = yield* redacted({
        ...base,
        type: "handoff",
        contextHandoffId: ContextHandoffId.make("handoff"),
        fromProviderThreadIds: [],
        toProviderThreadId: ProviderThreadId.make("provider-thread"),
        fromProviderInstanceIds: [],
        toProviderInstanceId: ProviderInstanceId.make("codex"),
        strategy: "full_thread_summary",
        summary: `The log showed ${token}.`,
      });
      assert.deepInclude(item, {
        type: "handoff",
        summary: `The log showed [redacted].\n\n${MASKED_NOTE}`,
      });
    }),
  );

  it.effect("keeps a delegated task result, masked, with the line", () =>
    Effect.gen(function* () {
      const item = yield* redacted({
        ...base,
        type: "subagent",
        subagentId: NodeId.make("task"),
        origin: "app_owned",
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        childThreadId: null,
        prompt: "Fix the test.",
        result: `Fixed. The log showed ${token}.`,
      });
      assert.deepInclude(item, {
        type: "subagent",
        prompt: "Fix the test.",
        result: `Fixed. The log showed [redacted].\n\n${MASKED_NOTE}`,
      });
    }),
  );

  it.effect("keeps a card whose id or field names look like a secret", () =>
    Effect.gen(function* () {
      const card: OrchestrationV2TurnItem = {
        ...base,
        id: TurnItemId.make(oldTestId),
        status: "waiting",
        type: "secret_request",
        label: "Account",
        reason: "Sign in.",
        // Written out, `"secret":false}],` reads as a name and a value.
        fields: [{ name: "email", label: "Email", secret: false }],
        secretStatus: "pending",
      };
      assert.deepEqual(yield* redacted(card), card);
    }),
  );

  it.effect("masks a value that matches only beside its field name", () =>
    Effect.gen(function* () {
      const item = yield* redacted({
        ...base,
        type: "dynamic_tool",
        toolName: "sign_in",
        input: { user: "fixture", password: ["fixture", "value", "only"].join("-") },
      });
      assert.deepInclude(item, {
        type: "dynamic_tool",
        input: { user: "fixture", password: "[redacted]" },
      });
    }),
  );

  it.effect("shows that a message which is only a secret was withheld", () =>
    Effect.gen(function* () {
      assert.strictEqual(textOf(yield* redacted(reply(token))), WITHHELD_NOTICE);
    }),
  );

  it.effect("adds no line while the reply is still streaming", () =>
    Effect.gen(function* () {
      assert.strictEqual(textOf(yield* redacted(reply(`a ${token}`, true))), "a [redacted]");
    }),
  );

  it.effect("withholds a text with too many matches to mask, and keeps the message", () =>
    Effect.gen(function* () {
      const item = yield* redacted(reply(`${token} `.repeat(4097)));
      assert.strictEqual(item.type, "assistant_message");
      assert.strictEqual(textOf(item), WITHHELD_NOTICE);
    }),
  );

  it.effect("keeps a notice in place of an item that cannot be masked", () =>
    Effect.gen(function* () {
      const policy = yield* LocalSecretPolicy;
      // Spans two list entries, so no single string can be masked.
      const scanner = compileSecretPatterns([
        { id: "across", pattern: 'alpha","beta', ignoreCase: false },
      ]);
      policy.register(() => scanner);
      const item = yield* redacted({
        ...base,
        type: "dynamic_tool",
        toolName: "list",
        input: ["alpha", "beta"],
      });
      assert.deepInclude(item, { id: base.id, type: "system_notice", message: WITHHELD_NOTICE });
    }).pipe(Effect.provide(LocalSecretPolicy.layer)),
  );

  it.effect("keeps every event and says so when nothing can be checked yet", () =>
    Effect.gen(function* () {
      const policy = yield* LocalSecretPolicy;
      policy.register(() => undefined);
      const redact = yield* makeToolActivityRedactor;
      const events = redact.events([
        {
          type: "turn-item.updated",
          id: EventId.make("event"),
          threadId: base.threadId,
          occurredAt: base.updatedAt,
          payload: reply("Not checked."),
        },
      ]);
      assert.lengthOf(events, 1);
      assert.deepInclude(events[0]!.payload, {
        // Its own id, so an earlier stored copy of the item stays.
        id: TurnItemId.make("item:unchecked"),
        type: "system_notice",
        message: UNCHECKED_NOTICE,
      });
      assert.notInclude(JSON.stringify(events), "Not checked.");
    }).pipe(Effect.provide(LocalSecretPolicy.layer)),
  );

  it("tells the sender of a thread message what the history will not show", () => {
    const scanners = [builtInSecrets];
    assert.isUndefined(sentMessageSecretNotice("Run the tests.", scanners));
    assert.include(sentMessageSecretNotice(`Use ${token} to push.`, scanners), "is masked");
    assert.include(sentMessageSecretNotice(token, scanners), WITHHELD_NOTICE);
    assert.include(sentMessageSecretNotice("Run the tests.", undefined), "could not be checked");
  });

  it.effect("marks a masked ask answer for the reader and tells the agent", () =>
    Effect.gen(function* () {
      const client = chatClient(
        { signedChat: () => Effect.die("not called") },
        "thread",
        "codex",
        "machine",
      );
      assert.deepEqual(yield* client.maskAnswer("The Linux one."), {
        text: "The Linux one.",
        choice: undefined,
        notice: undefined,
      });
      const masked = yield* client.maskAnswer(`It is ${token}.`);
      assert.strictEqual(masked.text, `It is [redacted].\n\n${MASKED_NOTE}`);
      assert.include(masked.notice, "masked");
      assert.strictEqual((yield* client.maskAnswer(token)).text, WITHHELD_NOTICE);
    }),
  );

  it.effect("shows a notice in place of an app view that holds a secret", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const attachmentsDir = yield* fs.makeTempDirectoryScoped();
      const reference = yield* snapshotMcpApp({
        attachmentsDir,
        threadId: base.threadId,
        server: "server",
        tool: "tool",
        resourceUri: "ui://app",
        contents: [
          {
            uri: "ui://app",
            mimeType: MCP_APP_MIME_TYPE,
            text: `<p>${token}</p>`,
            _meta: { ui: { permissions: { camera: {} } } },
          },
        ],
      });
      assert.isDefined(reference);
      assert.isUndefined(reference?.permissions);
      const written = yield* fs.readFileString(`${attachmentsDir}/${reference!.attachmentId}.html`);
      assert.include(written, WITHHELD_NOTICE);
      assert.notInclude(written, token);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
