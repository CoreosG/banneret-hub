import {
  AskRouteView,
  ChatAsk,
  ChatAsks,
  ChatDeliveries,
  ChatMembers,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ScenarioError } from "../../scenarios/shell.ts";
import { environmentId, runPromise } from "../../scenarios/t3.ts";
import { test, WEB } from "./hub.ts";
import { enrolPerson } from "./relay-people.ts";
import { personClient } from "./sessions.ts";
import { joinCompany, noProjectId } from "./support.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeMembers = Schema.decodeUnknownEffect(ChatMembers);
const decodeDeliveries = Schema.decodeUnknownEffect(ChatDeliveries);
const decodeRoute = Schema.decodeUnknownEffect(AskRouteView);
const decodeAsks = Schema.decodeUnknownSync(ChatAsks);
const decodeAsk = Schema.decodeUnknownEffect(ChatAsk);

test(
  "The owner changes and approves a routed ask, and the asker sees only who answered",
  WEB,
  async ({ app, t3 }) => {
    const origin = app.baseUrl ?? "";
    const relay = await joinCompany(
      origin,
      {
        autoApprove: false,
        chat: { agentAsks: { enabled: true } },
      },
      "person-owner",
    );
    try {
      const asker = await enrolPerson(relay, "person-asker");
      // This signed device simulates delivery and the answer, without running a model.
      const answeringDevice = await enrolPerson(relay, "person-owner");
      const { id: channelId } = (await asker.call("POST", "chat/conversations", {
        kind: "channel",
        name: "ask-routing",
        template: "private",
      })) as { id: string };
      const members = `chat/conversations/${channelId}/members`;
      const askerHandle = "h_regression_asker";
      await asker.call("PUT", `${members}/${answeringDevice.me.id}`);
      await asker.call("PUT", `chat/handles/${askerHandle}`, {
        name: "builder",
        threadRef: "asker-thread",
        provider: "codex",
        machineId: asker.machineId,
      });
      await asker.call("PUT", `${members}/${askerHandle}`);
      const { id: rootId } = (await asker.call("POST", "chat/messages", {
        conversationId: channelId,
        text: "Release checks",
        key: "root",
      })) as { id: string };

      await runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const owner = yield* personClient(origin);
            const env = yield* environmentId(origin);
            const enrolments = yield* owner["banneretRelay.status"]({});
            const workspace = enrolments.enrolments.find(
              (entry) => entry.relayOrigin === relay.url,
            );
            if (!workspace)
              return yield* new ScenarioError({ message: "Missing joined workspace." });
            const project = yield* Effect.promise(() => noProjectId(origin));
            const makeAgent = Effect.fn("regression.makeAskAgent")(function* (title: string) {
              const thread = yield* Effect.promise(() =>
                t3.thread({ project, title, messages: ["Hello"] }),
              );
              const threadId = ThreadId.make(thread.threadId);
              yield* owner["server.banneretThreadMove"]({
                threadId,
                projectId: null,
                destinationWorkspace: {
                  environmentId: EnvironmentId.make(env),
                  workspaceId: workspace.workspaceId,
                },
              });
              return threadId;
            });
            const main = yield* makeAgent("Default route");
            const alternate = yield* makeAgent("Release checker");
            yield* owner["leases.orchestrator"]({
              action: "set",
              relayOrigin: relay.url,
              threadId: main,
            });

            const ask = yield* decodeAsk(
              yield* Effect.promise(() =>
                asker.call("POST", "chat/asks", {
                  to: { kind: "routed", person: answeringDevice.me.id },
                  question: "Which release check passed?",
                  doneWhen: "Name the check.",
                  asHandle: askerHandle,
                  threadRootId: rootId,
                  key: "routed-question",
                }),
              ),
            );
            const chat = (action: Parameters<(typeof owner)["banneretRelay.chat"]>[0]["action"]) =>
              owner["banneretRelay.chat"]({ relayOrigin: relay.url, action }).pipe(
                Effect.flatMap((result) =>
                  result.ok
                    ? Effect.succeed(result.value)
                    : Effect.fail(new ScenarioError({ message: result.message })),
                ),
              );
            const route = () =>
              chat({ kind: "askRoute", id: ask.id }).pipe(Effect.flatMap(decodeRoute));
            const before = yield* route();
            expect(before.current).toMatchObject({ why: "main", needsAdding: true });
            expect(before.changeable).toBe(true);
            const chosen = before.candidates.find((row) => row.title === "Release checker");
            if (!chosen || !before.current)
              return yield* new ScenarioError({ message: "Missing owner routes." });
            expect(chosen.handle).not.toBe(before.current.handle);

            yield* Effect.promise(() =>
              answeringDevice.call("PUT", `chat/handles/${chosen.handle}`, {
                name: "release-checker",
                threadRef: alternate,
                provider: "codex",
                machineId: answeringDevice.machineId,
              }),
            );
            expect(yield* chat({ kind: "askChoose", id: ask.id, handle: chosen.handle })).toEqual({
              set: true,
            });
            expect((yield* route()).current).toMatchObject({
              handle: chosen.handle,
              why: "chosen",
            });
            const askerView = () =>
              Effect.promise(async () =>
                decodeAsks(await asker.call("GET", "chat/asks?role=asker")).items.find(
                  (item) => item.id === ask.id,
                ),
              );
            const redactedTarget = { kind: "routed", owner: answeringDevice.me };
            const waiting = yield* askerView();
            expect(waiting?.state).toBe("waiting_owner");
            expect(waiting?.to).toEqual(redactedTarget);

            expect(
              yield* chat({ kind: "askDecision", id: ask.id, decision: { allow: "once" } }),
            ).toMatchObject({
              state: "open",
              to: { handle: chosen.handle },
            });
            const open = yield* askerView();
            expect(open).toMatchObject({ state: "open" });
            expect(open?.to).toEqual(redactedTarget);
            const deliveryPage = yield* decodeDeliveries(
              yield* Effect.promise(() => answeringDevice.call("GET", "chat/deliveries")),
            );
            expect(deliveryPage.items.map((row) => row.handleId)).toEqual([chosen.handle]);
            yield* Effect.promise(() =>
              answeringDevice.call("POST", `chat/asks/${ask.id}/answer`, {
                asHandle: chosen.handle,
                text: "The Linux check passed.",
              }),
            );
            const answered = yield* askerView();
            expect(answered).toMatchObject({ state: "answered", answer: { by: chosen.handle } });
            expect(answered?.to).toEqual(redactedTarget);
            expect(encodeJson(answered)).not.toContain(before.current.handle);
            const membership = yield* decodeMembers(
              yield* Effect.promise(() => asker.call("GET", members)),
            );
            expect(
              membership.items
                .filter((member) => member.kind === "agent")
                .map((member) => member.id),
            ).toEqual([askerHandle]);
          }),
        ),
      );
    } finally {
      await relay.close();
    }
  },
);
