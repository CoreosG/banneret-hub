import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  ContextHandoffId,
  ContextTransferId,
  EventId,
  GuestMessageId,
  GuestShareId,
  MessageId,
  NodeId,
  OrchestrationV2DomainEvent,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { CodexProviderCapabilitiesV2 } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { laneBriefSection } from "../chat/LaneText.ts";
import {
  LocalSecretPolicy,
  MASKED_NOTE,
  UNCHECKED_NOTICE,
  WITHHELD_NOTICE,
} from "./localSecretPolicy.ts";
import { redactRecordEvent, redactResponse } from "./recordSecrets.ts";
import { builtInSecrets, compileSecretPatterns } from "./secretScan.ts";
import { makeToolActivityRedactor } from "./toolActivitySecrets.ts";

// Built from parts, so a patch of this file matches no pattern. It is not a real secret.
const token = ["gh", "p_", "Z".repeat(36)].join("");
const secret = `Use ${token} to push.`;
const masked = "Use [redacted] to push.";
const noted = `${masked}\n\n${MASKED_NOTE}`;

const now = DateTime.makeUnsafe(0);
const threadId = ThreadId.make("thread");
const runId = RunId.make("run");
const nodeId = NodeId.make("node");
const instance = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: instance, model: "model" };

const event = <T extends OrchestrationV2DomainEvent["type"]>(type: T, payload: unknown) =>
  ({
    id: EventId.make("event"),
    threadId,
    occurredAt: now,
    type,
    payload,
  }) as unknown as OrchestrationV2DomainEvent;

const thread = (text: string): OrchestrationV2AppThread => ({
  createdBy: "user",
  creationSource: "web",
  id: threadId,
  projectId: ProjectId.make("project"),
  title: text,
  providerInstanceId: instance,
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  forkedFrom: null,
  rollbackFailure: { requestId: CommandId.make("command"), message: text },
  guestShare: {
    id: GuestShareId.make("share"),
    host: "env.t3.test",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-01-02T00:00:00.000Z",
    guestName: "Guest",
    messages: [
      {
        id: GuestMessageId.make("guest-message"),
        text,
        status: "pending",
        submittedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  },
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const run = (text: string): OrchestrationV2Run => ({
  id: runId,
  threadId,
  ordinal: 1,
  providerInstanceId: instance,
  modelSelection,
  providerThreadId: null,
  userMessageId: MessageId.make("message"),
  rootNodeId: null,
  activeAttemptId: null,
  status: "completed",
  requestedAt: now,
  startedAt: null,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
  restartCancelledBackgroundWork: [{ kind: "shell", label: text, id: "task" }],
});

const message = (role: "user" | "assistant" | "system", text: string, streaming = false) => ({
  createdBy: "agent",
  creationSource: "provider",
  id: MessageId.make("message"),
  threadId,
  runId,
  nodeId,
  role,
  text,
  attachments: [],
  streaming,
  createdAt: now,
  updatedAt: now,
});

const session = (text: string) => ({
  id: ProviderSessionId.make("session"),
  driver,
  providerInstanceId: instance,
  status: "error",
  cwd: "/work",
  model: null,
  capabilities: CodexProviderCapabilitiesV2,
  extensionStatuses: [{ key: "status", text }],
  createdAt: now,
  updatedAt: now,
  lastError: text,
});

const providerThread = (text: string) => ({
  id: ProviderThreadId.make("provider-thread"),
  driver,
  providerInstanceId: instance,
  providerSessionId: null,
  appThreadId: threadId,
  ownerNodeId: null,
  nativeThreadRef: null,
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: null,
  lastRunOrdinal: null,
  handoffIds: [],
  forkedFrom: null,
  pendingBackgroundTasks: [{ kind: "command", taskId: "task", description: text }],
  contextUsage: null,
  nativeMetadata: { title: text },
  goal: { objective: text, status: "active", lastCheck: text },
  createdAt: now,
  updatedAt: now,
});

const transfer = (text: string) => ({
  id: ContextTransferId.make("transfer"),
  type: "fork",
  sourceThreadId: threadId,
  targetThreadId: ThreadId.make("target"),
  sourcePoint: { threadId },
  basePoint: null,
  sourceProviderInstanceId: null,
  targetProviderInstanceId: null,
  targetRunId: null,
  status: "failed",
  resolution: null,
  createdBy: "user",
  error: text,
  createdAt: now,
  updatedAt: now,
  consumedAt: null,
});

const handoff = (text: string) => ({
  id: ContextHandoffId.make("handoff"),
  threadId,
  targetRunId: runId,
  fromProviderThreadIds: [],
  toProviderThreadId: ProviderThreadId.make("provider-thread"),
  coveredRunOrdinals: { from: 1, to: 1 },
  strategy: "full_thread_summary",
  status: "ready",
  summaryMessageId: null,
  summaryText: text,
  history: {
    messages: [
      {
        role: "user",
        text,
        threadId,
        runId,
        itemId: TurnItemId.make("item"),
        providerThreadId: null,
        status: "completed",
        kind: "user_message",
      },
    ],
    coverage: "Run 1.",
    omittedItems: 0,
  },
  createdByProviderInstanceId: null,
  createdAt: now,
  updatedAt: now,
});

const plan = {
  id: PlanId.make("plan"),
  threadId,
  runId,
  nodeId,
  status: "active",
};

// Each covered event with `text` in every field that is masked. `line` is what the one field that
// gets the explaining line holds, where there is one.
const covered: ReadonlyArray<
  readonly [name: string, make: (text: string, line?: string) => OrchestrationV2DomainEvent]
> = [
  [
    "message.updated from an agent",
    (text, line = text) => event("message.updated", message("assistant", line)),
  ],
  [
    "a sent message, with what is attached to it",
    (text, line = text) =>
      event("message.updated", {
        ...message("user", line),
        context: {
          version: 1,
          guest: { guestMessageId: "guest-message", name: "Guest", text },
          records: [
            {
              version: 1,
              kind: "terminal",
              contextId: "terminal-1",
              label: text,
              terminalId: "terminal",
              terminalLabel: "Terminal",
              lineStart: 1,
              lineEnd: 2,
              text,
            },
            {
              version: 1,
              kind: "review-comment",
              contextId: "review-1",
              label: text,
              sectionId: "section",
              sectionTitle: "Section",
              filePath: "src/index.ts",
              startIndex: 0,
              endIndex: 1,
              rangeLabel: "1",
              text,
              diff: text,
            },
          ],
        },
        notification: {
          source: { kind: "delegated_task", taskIds: [nodeId] },
          outcome: "completed",
          summary: text,
          detail: text,
        },
      }),
  ],
  [
    "message.updated from the system",
    (text, line = text) => event("message.updated", message("system", line)),
  ],
  [
    "subagent.updated",
    (text, line = text) =>
      event("subagent.updated", {
        id: NodeId.make("task"),
        threadId,
        runId,
        parentNodeId: nodeId,
        origin: "app_owned",
        createdBy: "agent",
        driver,
        providerInstanceId: instance,
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: text,
        title: text,
        model: null,
        status: "completed",
        progress: text,
        workflow: {
          name: text,
          phases: [{ index: 0, title: text }],
          agents: [
            {
              index: 0,
              label: text,
              state: "completed",
              phaseTitle: text,
              prompt: text,
              result: text,
            },
          ],
        },
        result: line,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
      }),
  ],
  [
    "plan.updated with a proposed plan",
    (text, line = text) =>
      event("plan.updated", { ...plan, kind: "proposed_plan", markdown: line }),
  ],
  [
    "plan.updated with a task list",
    (text, line = text) =>
      event("plan.updated", {
        ...plan,
        kind: "todo_list",
        steps: [{ id: "step", text, status: "pending" }],
        explanation: line,
      }),
  ],
  [
    "runtime-request.updated",
    (text, line = text) =>
      event("runtime-request.updated", {
        id: RuntimeRequestId.make("request"),
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "resolved",
        responseCapability: { type: "not_resumable", reason: text },
        createdAt: now,
        resolvedAt: now,
        feedback: line,
        answers: { question: text },
      }),
  ],
  ["thread.created", (text) => event("thread.created", thread(text))],
  ["thread.metadata-updated", (text) => event("thread.metadata-updated", thread(text))],
  ["run.created", (text) => event("run.created", run(text))],
  ["run.updated", (text) => event("run.updated", run(text))],
  [
    "run.background-work-cancelled",
    (text) =>
      event("run.background-work-cancelled", {
        runId,
        restartCancelledBackgroundWork: run(text).restartCancelledBackgroundWork,
      }),
  ],
  ["provider-session.attached", (text) => event("provider-session.attached", session(text))],
  ["provider-session.updated", (text) => event("provider-session.updated", session(text))],
  [
    "provider-session.detached",
    (text) =>
      event("provider-session.detached", {
        providerSessionId: ProviderSessionId.make("session"),
        detachedAt: now,
        reason: text,
      }),
  ],
  ["provider-thread.updated", (text) => event("provider-thread.updated", providerThread(text))],
  ["context-transfer.created", (text) => event("context-transfer.created", transfer(text))],
  ["context-transfer.updated", (text) => event("context-transfer.updated", transfer(text))],
  ["context-handoff.updated", (text) => event("context-handoff.updated", handoff(text))],
];

const isEvent = Schema.is(OrchestrationV2DomainEvent);
const scanners = [builtInSecrets];

describe("stored events with something that looks like a secret", () => {
  it.each(covered)("masks %s, and nothing but its text", (_name, make) => {
    assert.isTrue(isEvent(make(secret)), "the fixture is a valid event");
    assert.deepEqual(redactRecordEvent(make(secret), scanners), make(masked, noted));
  });

  it.each(covered)("withholds unchecked text in %s, and keeps what was stored", (_name, make) => {
    assert.deepEqual(redactRecordEvent(make(secret), undefined), make(UNCHECKED_NOTICE));
    const stored = make("Stored earlier.").payload;
    assert.deepEqual(redactRecordEvent(make(secret), undefined, stored), make("Stored earlier."));
  });

  it.each(covered)("leaves %s alone when nothing matches", (_name, make) => {
    const clean = make("Run the tests.");
    assert.strictEqual(redactRecordEvent(clean, scanners), clean);
  });

  it("masks the lists in an attached preview note", () => {
    const noteOn = (text: string) =>
      event("message.updated", {
        ...message("user", "Look."),
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "preview-annotation",
              contextId: "preview-1",
              label: "Preview",
              annotationId: "annotation",
              pageUrl: text,
              pageTitle: text,
              comment: text,
              targetSummary: text,
              styleChanges: [text],
              elements: [
                {
                  pageUrl: text,
                  pageTitle: text,
                  tagName: "div",
                  selector: text,
                  htmlPreview: text,
                  componentName: null,
                  source: null,
                  styles: text,
                },
              ],
              styleChangeDetails: [
                {
                  targetId: "target",
                  selector: null,
                  property: "color",
                  previousValue: text,
                  value: text,
                },
              ],
            },
          ],
        },
      });
    assert.isTrue(isEvent(noteOn(secret)), "the fixture is a valid event");
    assert.deepEqual(redactRecordEvent(noteOn(secret), scanners), noteOn(masked));
  });

  it("leaves an agent's lane brief in what was sent to it", () => {
    const nonce = "0".repeat(32);
    const asked = event(
      "message.updated",
      message("user", `${laneBriefSection("Review only.", nonce)}Check the export.`),
    );
    assert.strictEqual(redactRecordEvent(asked, scanners), asked);
  });

  const returned = (value: unknown, notAsReturned?: true) =>
    event("run.output-submitted", {
      runId,
      output: {
        value,
        submittedAt: "2026-01-01T00:00:00.000Z",
        ...(notAsReturned ? { masked: true } : {}),
      },
    });

  it("masks a run's result in place, keeps its shape and marks it", () => {
    const result = (text: string) => ({ steps: [text, "done"], passed: true, count: 2 });
    assert.deepEqual(
      redactRecordEvent(returned(result(secret)), scanners),
      returned(result(masked), true),
    );
  });

  it("leaves a run's result alone when nothing matches", () => {
    const clean = returned({ steps: ["done"], passed: true, next: null });
    assert.strictEqual(redactRecordEvent(clean, scanners), clean);
  });

  it("withholds a run's result while nothing can be checked", () => {
    assert.deepEqual(
      redactRecordEvent(returned({ answer: secret }), undefined),
      returned(UNCHECKED_NOTICE, true),
    );
  });

  it("masks an answer on its way to the provider", () => {
    // Unchecked, every answer becomes the notice, whatever shape it had.
    const answer = (text: string): { feedback: string; answers: Record<string, unknown> } => ({
      feedback: text,
      answers: { first: text, second: [text] },
    });
    assert.deepEqual(redactResponse(answer(secret), scanners), answer(masked));
    assert.deepEqual(redactResponse(answer(secret), undefined), {
      feedback: UNCHECKED_NOTICE,
      answers: { first: UNCHECKED_NOTICE, second: UNCHECKED_NOTICE },
    });
    const clean = answer("Yes.");
    assert.strictEqual(redactResponse(clean, scanners), clean);
  });

  it("gives a list entry the stored text of that entry only", () => {
    const steps = (...entries: ReadonlyArray<readonly [id: string, text: string]>) =>
      event("plan.updated", {
        ...plan,
        kind: "todo_list",
        steps: entries.map(([id, text]) => ({ id, text, status: "pending" })),
      });
    assert.deepEqual(
      redactRecordEvent(
        steps(["new", secret], ["kept", secret]),
        undefined,
        steps(["kept", "Stored earlier."]).payload,
      ),
      steps(["new", UNCHECKED_NOTICE], ["kept", "Stored earlier."]),
    );
  });

  it("adds no line while an agent's reply is still streaming", () => {
    assert.deepEqual(
      redactRecordEvent(event("message.updated", message("assistant", secret, true)), scanners),
      event("message.updated", message("assistant", masked, true)),
    );
  });

  it("keeps the id of a question and masks an answer that matches only beside it", () => {
    const answered = (password: string) =>
      event("runtime-request.updated", {
        id: RuntimeRequestId.make("request"),
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "resolved",
        responseCapability: { type: "message" },
        createdAt: now,
        resolvedAt: now,
        answers: { user: "fixture", password },
      });
    assert.deepEqual(
      redactRecordEvent(answered(["fixture", "value", "only"].join("-")), scanners),
      answered("[redacted]"),
    );
  });

  it("withholds a text whose masked form no longer fits its field", () => {
    const grows = compileSecretPatterns([{ id: "short", pattern: "x1", ignoreCase: false }]);
    const status = (text: string) =>
      event("provider-session.updated", { ...session(text), lastError: null });
    assert.deepEqual(
      redactRecordEvent(status("x1 ".repeat(1000).trim()), [grows]),
      status(WITHHELD_NOTICE),
    );
  });

  it.effect("reads what is stored only while nothing can be checked", () =>
    Effect.gen(function* () {
      const policy = yield* LocalSecretPolicy;
      let reads = 0;
      let available = true;
      policy.register(() => (available ? null : undefined));
      const redact = yield* makeToolActivityRedactor;
      const projection = {
        getThreadRecords: () =>
          Effect.sync(() => {
            reads++;
            return { thread: thread("Stored earlier.") } as never;
          }),
      };
      const write = (text: string) =>
        redact.normalizeEvents(
          [event("thread.metadata-updated", thread(text))],
          Effect.succeed,
          { concurrency: 1 },
          projection,
        );
      assert.deepEqual(yield* write(secret), [event("thread.metadata-updated", thread(masked))]);
      assert.strictEqual(reads, 0);
      available = false;
      assert.deepEqual(yield* write(secret), [
        event("thread.metadata-updated", thread("Stored earlier.")),
      ]);
      assert.strictEqual(reads, 1);
    }).pipe(Effect.provide(LocalSecretPolicy.layer)),
  );
});
