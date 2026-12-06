import {
  AGENT_ASK_ROUTING_FLAG,
  CHAT_ANSWER_MODE_FLAG,
  CHAT_LIMITS_FLAG,
  CHAT_POLICY_FLAG,
  ChatAnswerMode,
  ChatReviewPolicy,
  ConfigurableChatLimits,
  type EffectiveChatAnswerMode,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { RelayCallError } from "./RelayClient.ts";

const advertisement = Schema.decodeUnknownOption(
  Schema.Struct({
    me: Schema.Struct({ id: Schema.NonEmptyString, machineId: Schema.NonEmptyString }),
    expiresAt: Schema.optionalKey(Schema.String),
    sections: Schema.Array(
      Schema.Struct({
        id: Schema.optionalKey(Schema.Unknown),
        kind: Schema.String,
        version: Schema.optionalKey(Schema.Unknown),
        flags: Schema.Array(Schema.String),
      }),
    ),
    chat: Schema.optionalKey(Schema.Unknown),
  }),
);
const chatSection = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/)),
    kind: Schema.Literal("chat"),
    version: Schema.Literal(1),
    flags: Schema.Array(
      Schema.Literals([
        "agent_asks",
        "agent_ask_policy_patch",
        "handoffs",
        "reviews",
        "agent_pause",
        "channel_access",
        "join_requests",
        "agent_inbox",
        "channels",
        "private_channels",
        "dms",
        "group_dms",
        "threads",
        "agents",
        "agent_dms",
        "agent_owner_dm_read",
        "others_agents",
        "asks",
        "task_links",
        "reactions",
        "search",
        "promote",
        "pins",
        "agent_lane",
        "recipes",
        AGENT_ASK_ROUTING_FLAG,
        "secret_scan",
        CHAT_LIMITS_FLAG,
        CHAT_POLICY_FLAG,
        CHAT_ANSWER_MODE_FLAG,
      ]),
    ).check(Schema.isUnique()),
  }),
);
const decodeLimits = Schema.decodeUnknownOption(ConfigurableChatLimits);
const decodePolicy = Schema.decodeUnknownOption(
  Schema.Struct({
    reviewPolicy: Schema.optionalKey(ChatReviewPolicy),
  }),
);
const decodeCompanyMode = Schema.decodeUnknownOption(
  Schema.Struct({
    rate: Schema.Struct({ agentAsks: Schema.Struct({ answerMode: ChatAnswerMode }) }),
  }),
);

const fields = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
const items = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const bytes = (value: unknown) => (typeof value === "string" ? Buffer.byteLength(value) : 0);
const DEFAULT_TEXT_BYTES = 16_384;
const DEFAULT_MANAGERS = 199;
const MAX_REQUEST_BYTES = 1024 * 1024;

interface ChatPolicy {
  limits?: ConfigurableChatLimits;
  review?: ChatReviewPolicy;
  companyMode?: ChatAnswerMode;
}

function readPolicy(
  body: unknown,
  machineId: string,
  personId: string,
  now: number,
): ChatPolicy | undefined {
  const decoded = advertisement(body);
  if (decoded._tag === "None") return;
  const { chat, me, expiresAt, sections } = decoded.value;
  if (me.machineId !== machineId || me.id !== personId) return;
  if (expiresAt !== undefined) {
    const expiry = DateTime.make(expiresAt);
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(expiresAt) ||
      expiry._tag === "None" ||
      DateTime.toEpochMillis(expiry.value) <= now ||
      DateTime.formatIso(expiry.value).slice(0, 19) !== expiresAt.slice(0, 19)
    )
      return;
  }
  const chatSections = sections.filter(
    ({ id, kind, flags }) =>
      kind === "chat" ||
      id === "chat" ||
      flags.some(
        (flag) =>
          flag === CHAT_LIMITS_FLAG || flag === CHAT_POLICY_FLAG || flag === CHAT_ANSWER_MODE_FLAG,
      ),
  );
  if (chatSections.length > 1 || (chatSections.length === 0 && chat !== undefined)) return;
  const section = chatSections[0] === undefined ? undefined : chatSection(chatSections[0]);
  if (section?._tag === "None") return;
  const flags = section?.value.flags ?? [];
  const policy: ChatPolicy = {};
  if (flags.includes(CHAT_LIMITS_FLAG)) {
    const limits = decodeLimits(chat);
    if (limits._tag === "None") return;
    policy.limits = limits.value;
  }
  if (flags.includes(CHAT_POLICY_FLAG)) {
    const review = decodePolicy(chat);
    if (review._tag === "None" || (flags.includes("reviews") && !review.value.reviewPolicy)) return;
    if (review.value.reviewPolicy) policy.review = review.value.reviewPolicy;
  }
  if (flags.includes(CHAT_ANSWER_MODE_FLAG)) {
    const mode = decodeCompanyMode(chat);
    if (mode._tag === "None") return;
    policy.companyMode = mode.value.rate.agentAsks.answerMode;
  }
  return policy;
}

export function makeChatPolicy() {
  let saved: { machineId: string; personId: string; policy: ChatPolicy } | undefined;
  return {
    // Default | valid enrolled document → active. Active | bad, expired, failed or 304 → keep.
    // Active | valid document without an extension → defaults for that extension. Leave/restart → default.
    advertise(machineId: string, personId: string, body: unknown, now: number) {
      const policy = readPolicy(body, machineId, personId, now);
      if (!policy) return false;
      saved = { machineId, personId, policy };
      return true;
    },
    current(machineId: string, personId: string | undefined) {
      return saved?.machineId === machineId && saved.personId === personId
        ? saved.policy
        : undefined;
    },
    clear() {
      saved = undefined;
    },
  };
}

function effectiveAnswerMode(company: ChatAnswerMode, owner: unknown): EffectiveChatAnswerMode {
  if (company === "read_only") return { mode: "read_only", source: "company" };
  return { mode: owner === "owner_policy" ? "owner_policy" : "read_only", source: "owner" };
}

const refuse = (status: number, code: string, message: string) =>
  new RelayCallError({ status, code, message, retryable: false });

/** Validate draft inputs. Shared counts and role/channel rights are decided atomically by the relay. */
export function checkChatWrite(
  policy: ChatPolicy | undefined,
  method: string,
  target: string,
  body: unknown,
) {
  if (body === undefined || method === "GET" || !target.startsWith("/relay/v1/chat/")) return;
  const path = target.slice("/relay/v1/chat/".length).split("?", 1)[0]!;
  const input = fields(body);
  const maxText = policy?.limits?.maxTextBytes ?? DEFAULT_TEXT_BYTES;
  const maxManagers = policy?.limits?.maxManagers ?? DEFAULT_MANAGERS;
  let prose: unknown[] = [];
  if (/^messages(\/[^/]+(\/progress)?)?$/.test(path)) {
    const card = fields(input.card);
    prose = [
      input.text,
      card.title,
      ...items(card.fields).flatMap((field) => [fields(field).label, fields(field).value]),
      ...items(card.links).flatMap((link) => [fields(link).label, fields(link).url]),
      ...items(input.steps).flatMap((step) => [fields(step).title, fields(step).state]),
    ];
  } else if (path === "asks") {
    prose = [input.question, input.context, input.doneWhen, ...items(input.choices)];
  } else if (/^asks\/[^/]+\/(answer|decision|confirm)$/.test(path)) {
    const findings = items(input.findings).map(fields);
    prose = [input.text, input.choice, input.reason, ...findings.map(({ text }) => text)];
    if (
      findings.some(
        ({ severity }) =>
          severity !== undefined &&
          (typeof severity !== "string" || !policy?.review?.severities.includes(severity)),
      )
    )
      return refuse(400, "malformed", "Choose a severity allowed by company review settings.");
    if (input.findings !== undefined && (!policy?.review || input.verdict !== "findings"))
      return refuse(
        400,
        "malformed",
        "Structured findings require a findings verdict and company review support.",
      );
  } else if (/^conversations(\/[^/]+)?$/.test(path)) {
    prose = [input.purpose];
    if (method === "POST" && items(input.managers).length > maxManagers) {
      const noun = maxManagers === 1 ? "manager" : "managers";
      return refuse(400, "capacity", `Choose up to ${maxManagers} additional channel ${noun}.`);
    }
  } else if (/^conversations\/[^/]+\/requests$/.test(path)) {
    prose = [input.note];
  } else if (path === "handoffs") {
    const note = fields(input.note);
    if (
      [note.goal, note.done, note.next, note.risks].reduce<number>(
        (sum, text) => sum + bytes(text),
        0,
      ) > maxText
    )
      return refuse(413, "too_large", `Shorten the hand-off note to ${maxText} bytes or less.`);
  } else if (/^(handoffs|deliveries)\/[^/]+\/(refuse|cancel|decline)$/.test(path)) {
    prose = [input.reason];
  } else if (
    path === "me/settings" &&
    fields(input.agentAskPolicyEdit).answerMode !== undefined &&
    !policy?.companyMode
  ) {
    return refuse(
      400,
      "answer_mode_unsupported",
      "This relay does not support changing how answers run.",
    );
  }
  if (prose.some((value) => bytes(value) > maxText))
    return refuse(413, "too_large", `Shorten the chat text to ${maxText} bytes or less per field.`);
  if (bytes(JSON.stringify(body)) > MAX_REQUEST_BYTES)
    return refuse(
      413,
      "too_large",
      "Shorten this chat write to fit within 1 MiB, including its attachments.",
    );
}

export function chatSettingsAnswerMode(policy: ChatPolicy | undefined, body: unknown) {
  const { effectiveAnswerMode: _untrusted, ...agentAsks } = fields(fields(body).agentAsks);
  const company = policy?.companyMode;
  return {
    ...fields(body),
    agentAsks: {
      ...agentAsks,
      ...(company !== undefined && {
        effectiveAnswerMode: effectiveAnswerMode(company, agentAsks.answerMode),
      }),
    },
  };
}
