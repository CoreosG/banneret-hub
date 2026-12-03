import * as Schema from "effect/Schema";

import { ChatPerson } from "./banneretChat.ts";

export const APPROVAL_REQUESTS_FLAG = "approval_requests";
export const APPROVAL_REQUEST_NEEDS_KIND = "approval_request";
export const APPROVAL_REQUEST_NEEDS_TITLE = "An approval request needs your attention";

export const ApprovalFingerprint = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const boundedText = (limit: number) => Schema.NonEmptyString.check(Schema.isMaxLength(limit));
const uri = boundedText(2000).check(Schema.makeFilter((value) => URL.canParse(value)));
const utf8 = new TextEncoder();
const upTo50 = <S extends Schema.Top>(item: S) =>
  Schema.Array(item).check(Schema.isMinLength(1), Schema.isMaxLength(50));

export const ApprovalRequestInput = Schema.Struct({
  type: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/)),
  projectKey: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
  taskId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/)),
  changeUrl: uri,
  head: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/)),
  steps: upTo50(
    boundedText(2000).check(Schema.makeFilter((step) => utf8.encode(step).length <= 2000)),
  ),
  evidence: upTo50(uri.check(Schema.isPattern(/^https:\/\/[^?#]+(?:#.*)?$/))),
  risks: Schema.NonEmptyString,
}).check(
  Schema.makeFilter(
    (input) =>
      utf8.encode(JSON.stringify(input)).length <= 20_000 ||
      "Expected a compact approval request of at most 20,000 UTF-8 bytes",
  ),
);
export type ApprovalRequestInput = typeof ApprovalRequestInput.Type;

const outcome = Schema.Literals(["approved", "declined"]);
export const ApprovalDecisionInput = Schema.Struct({ outcome, fingerprint: ApprovalFingerprint });
export type ApprovalDecisionInput = typeof ApprovalDecisionInput.Type;

export const ApprovalDecision = Schema.Struct({
  outcome,
  fingerprint: ApprovalFingerprint,
  decider: ChatPerson,
  at: Schema.String,
});
export type ApprovalDecision = typeof ApprovalDecision.Type;

export const ApprovalRequest = Schema.Struct({
  ...ApprovalRequestInput.fields,
  id: ApprovalFingerprint,
  taskUrl: uri,
  stepsDigest: ApprovalFingerprint,
  asker: ChatPerson,
  askerUrl: Schema.optionalKey(uri),
  fingerprint: ApprovalFingerprint,
  createdAt: Schema.String,
  decision: Schema.optionalKey(ApprovalDecision),
  staleAt: Schema.optionalKey(Schema.String),
  typeTitle: boundedText(160),
  handling: Schema.Literals(["human", "persona", "auto"]),
  persona: Schema.optionalKey(boundedText(100)),
  nextStep: Schema.optionalKey(boundedText(2000)),
  canDecide: Schema.Boolean,
}).check(
  Schema.makeFilter(({ persona, nextStep }) => nextStep === undefined || persona !== undefined),
);
export type ApprovalRequest = typeof ApprovalRequest.Type;

export const ApprovalRequestPage = Schema.Struct({
  items: Schema.Array(ApprovalRequest).check(Schema.isMaxLength(100)),
  nextCursor: Schema.optionalKey(ApprovalFingerprint),
});
export type ApprovalRequestPage = typeof ApprovalRequestPage.Type;

export const ApprovalRequestAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read"), id: ApprovalFingerprint }),
  Schema.Struct({
    kind: Schema.Literal("list"),
    taskId: ApprovalRequestInput.fields.taskId,
    cursor: Schema.optionalKey(ApprovalFingerprint),
  }),
  Schema.Struct({
    kind: Schema.Literal("decide"),
    id: ApprovalFingerprint,
    decision: ApprovalDecisionInput,
  }),
]);
export type ApprovalRequestAction = typeof ApprovalRequestAction.Type;

const ApprovalRequestView = Schema.Struct({
  request: ApprovalRequest,
  repository: Schema.optionalKey(Schema.String),
});
export type ApprovalRequestView = typeof ApprovalRequestView.Type;

export const ApprovalRequestResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("request"), value: ApprovalRequestView }),
  Schema.Struct({
    kind: Schema.Literal("page"),
    items: Schema.Array(ApprovalRequestView),
    nextCursor: Schema.optionalKey(ApprovalFingerprint),
  }),
  Schema.Struct({
    kind: Schema.Literal("alreadyDecided"),
    decider: ChatPerson,
    outcome,
  }),
  Schema.Struct({
    kind: Schema.Literals(["headChanged", "bindingChanged", "readOnly", "off", "unavailable"]),
  }),
]);
export type ApprovalRequestResult = typeof ApprovalRequestResult.Type;
