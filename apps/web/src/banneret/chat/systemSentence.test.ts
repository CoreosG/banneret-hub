import { ChatMessages, type ChatMessage } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import example from "../../../../../docs/banneret/relay-v1/examples/chat-system-lines.json";
import { systemSentence } from "./systemSentence";

const lines = Schema.decodeUnknownSync(ChatMessages)(example).items;
const ada = { id: "p_ada", login: "ada-example" };
const bot = { id: "h_review", handle: "bo-example/reviewer", ownerLogin: "bo-example" };
const say = (systemEvent: string, detail: ChatMessage["detail"], kind?: "question" | "review") =>
  systemSentence({ systemEvent, ...(detail && { detail }) }, kind);

describe("system lines", () => {
  it("says each event of the contract's examples in plain words", () => {
    expect(lines.map((m) => [m.systemEvent, systemSentence(m)])).toEqual([
      [
        "task_linked",
        { text: "ada-example started the discussion for “Resume uploads after a reconnect”." },
      ],
      ["lease_taken", { text: "ada-example took the task." }],
      ["lease_released", { text: "ada-example released the task: Out of usage." }],
      ["lease_handed_over", { text: "ada-example released the task: Handing over." }],
      ["member_joined", { text: "ada-example joined the channel." }],
      [
        "outside_access_closed",
        {
          text: "ada-example closed this channel to outside collaborators. 2 outside collaborators were removed.",
        },
      ],
      ["outside_access_ended", { text: "bo-example’s access ended." }],
      [
        "ask_updated",
        { text: "bo-example declined the request.", reason: "I am away until Monday." },
      ],
      ["ask_auto_accepted", { text: "bo-example’s rule accepted the request automatically." }],
      [
        "not_delivered",
        { text: "This was not delivered. bo-example/reviewer could not be reached." },
      ],
      ["handoff_offered", { text: "ada-example offered the task to bo-example." }],
      ["handoff_accepted", { text: "bo-example’s rule accepted the offer automatically." }],
      [
        "handoff_declined",
        { text: "bo-example declined the offer.", reason: "No time this week." },
      ],
      [
        "handoff_closed",
        {
          text: "The offer was called off. The giver no longer holds the task, the task closed, or someone lost access to it.",
        },
      ],
      ["handoff_stalled", { text: "The hand-off is waiting on ada-example." }],
      ["takeover_notice", { text: "requester requested a takeover." }],
      ["takeover_objection", { text: "holder ended the takeover request." }],
      ["takeover_completed", { text: "requester took over the task." }],
    ]);
  });

  it("has no sentence without detail, or for an event or state it does not know", () => {
    for (const { detail: _detail, ...line } of lines) expect(systemSentence(line)).toBeUndefined();
    expect(say("channel_renamed", { actor: ada })).toBeUndefined();
    expect(say("toString", { actor: ada })).toBeUndefined();
    expect(say("ask_updated", { actor: ada, state: "parked" })).toBeUndefined();
    expect(say("handoff_closed", { actor: ada, state: "parked" })).toBeUndefined();
  });

  it.each([
    ["task_linked", { actor: ada }],
    ["lease_taken", { reason: "done" }],
    ["lease_released", { actor: ada }],
    ["lease_handed_over", { reason: "handing_over" }],
    ["takeover_notice", { count: 1 }],
    ["takeover_objection", { count: 1 }],
    ["takeover_completed", { count: 1 }],
    ["member_joined", { count: 1 }],
    ["outside_access_closed", { actor: ada }],
    ["outside_access_ended", { count: 1 }],
    ["ask_updated", { actor: ada }],
    ["ask_auto_accepted", { byRule: true }],
    ["not_delivered", { askId: "a_1" }],
    // Without the receiver the relay's own line says more.
    ["handoff_offered", { actor: ada, state: "offered" }],
    ["handoff_accepted", { byRule: true }],
    ["handoff_declined", { reason: "No." }],
    ["handoff_closed", { state: "withdrawn" }],
    ["handoff_closed", { actor: ada }],
  ] as const)("keeps the relay's text for %s when a fact is missing", (event, detail) => {
    expect(say(event, detail)).toBeUndefined();
  });

  it("shows a release reason someone typed as written", () => {
    expect(say("lease_released", { actor: ada, reason: "Waiting on **review**." })).toEqual({
      text: "ada-example released the task.",
      reason: "Waiting on **review**.",
    });
    expect(say("lease_handed_over", { actor: ada, reason: "Tests are left." })).toEqual({
      text: "ada-example released the task for someone else to continue.",
      reason: "Tests are left.",
    });
    expect(say("lease_released", { actor: ada, reason: "toString" })).toEqual({
      text: "ada-example released the task.",
      reason: "toString",
    });
  });

  it("uses configured and shipped labels and leaves free text as written", () => {
    const reasons = [
      { id: "waiting_on_vendor", label: "QA rejected", freeToContinueDefault: false },
      { id: "done", label: "Shipped!", freeToContinueDefault: false },
    ];
    const line = (reason: string) =>
      systemSentence(
        { systemEvent: "lease_released", detail: { actor: ada, reason } },
        undefined,
        reasons,
      );
    expect(line("waiting_on_vendor")).toEqual({
      text: "ada-example released the task: QA rejected.",
    });
    expect(line("done")).toEqual({ text: "ada-example released the task: Shipped!" });
    expect(line("out_of_usage")).toEqual({ text: "ada-example released the task: Out of usage." });
    expect(line("on_holiday")).toEqual({
      text: "ada-example released the task.",
      reason: "on_holiday",
    });
    expect(line("other")).toEqual({ text: "ada-example released the task.", reason: "other" });
  });

  it("says how an ask ended with the ask card's words, naming its kind when it is on screen", () => {
    expect(say("ask_updated", { state: "orphaned" }, "question")?.text).toBe(
      "This question ended early. It lost an agent, message or access it needs.",
    );
    expect(say("ask_updated", { state: "orphaned" })?.text).toBe(
      "This request ended early. It lost an agent, message or access it needs.",
    );
    expect(say("ask_updated", { state: "unanswered", reason: "head_moved" }, "review")?.text).toBe(
      "The pull request moved on before the review finished.",
    );
    expect(
      say("ask_updated", { actor: bot, state: "unanswered", reason: "token_cap" }, "review")?.text,
    ).toBe(
      "bo-example/reviewer gave no result. The agent reached its token limit before the review finished.",
    );
    expect(say("ask_updated", { actor: bot, state: "unanswered" })?.text).toBe(
      "bo-example/reviewer ended the request without a result.",
    );
    expect(say("ask_updated", { state: "expired" }, "question")?.text).toBe(
      "Time ran out before the question finished.",
    );
  });

  // A reader who may not see what the ask names gets the line without its id and reason.
  it.each([
    ["waiting_owner", "The request is waiting for approval.", undefined],
    ["open", "ada-example approved the request.", ada],
    ["draft", "bo-example/reviewer drafted an answer. It is waiting for approval.", bot],
    ["answered", "bo-example/reviewer answered the request.", bot],
    ["declined", "ada-example declined the request.", ada],
    ["cancelled", "ada-example cancelled the request.", ada],
    ["cancelled", "The request was cancelled.", undefined],
  ] as const)("says an ask is %s without its id", (state, text, actor) => {
    expect(say("ask_updated", { ...(actor && { actor }), state })).toEqual({ text });
  });

  it.each([
    [{ actor: ada, state: "withdrawn" }, "ada-example withdrew the offer."],
    [{ state: "expired" }, "The offer ran out of time."],
    [{ actor: ada, state: "closed" }, "ada-example took the task. The hand-off has ended."],
    [{ state: "closed" }, "The hand-off has ended."],
  ])("says how a hand-off closed: %o", (detail, text) => {
    expect(say("handoff_closed", detail)).toEqual({ text });
  });

  it("says a person's accept, a single removal and a wait with nobody named", () => {
    expect(say("handoff_accepted", { actor: ada })?.text).toBe("ada-example accepted the offer.");
    expect(say("outside_access_closed", { count: 1 })?.text).toBe(
      "This channel closed to outside collaborators. 1 outside collaborator was removed.",
    );
    expect(say("handoff_stalled", { handoffId: "ho_1" })?.text).toBe(
      "This hand-off has been waiting on this step for a while.",
    );
  });
});
