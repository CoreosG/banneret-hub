import {
  ApprovalDecisionInput,
  ApprovalRequest,
  ApprovalRequestPage,
  ChatPerson,
  type ApprovalRequestAction,
  type ApprovalRequestResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { RepositoriesReply, type RelayEnrolment } from "./Enrolment.ts";
import type { RelayCallError } from "./RelayClient.ts";

const path = "/relay/v1/approval-requests";
const decodeRequest = Schema.decodeUnknownOption(ApprovalRequest);
const decodePage = Schema.decodeUnknownOption(ApprovalRequestPage);
const decodeRepositories = Schema.decodeUnknownOption(RepositoriesReply);
const decodeReceipt = Schema.decodeUnknownOption(
  Schema.Struct({ decider: ChatPerson, outcome: ApprovalDecisionInput.fields.outcome }),
);

function refusal(error: RelayCallError): ApprovalRequestResult {
  if (error.status === 403 && error.code === "role_permission_missing") return { kind: "readOnly" };
  if (error.status === 409) {
    if (error.code === "approval_head_changed") return { kind: "headChanged" };
    if (error.code === "approval_binding_changed") return { kind: "bindingChanged" };
    if (error.code === "approval_already_decided") {
      const receipt = decodeReceipt(error.details);
      if (receipt._tag === "Some") return { kind: "alreadyDecided", ...receipt.value };
    }
  }
  return { kind: "unavailable" };
}

const repositoryNames = Effect.fn("BanneretApprovalRequests.repositoryNames")(function* (
  relay: RelayEnrolment,
  keys: ReadonlySet<string>,
) {
  const names = new Map<string, string>();
  let cursor: string | null = null;
  for (let page = 0; page < 20 && names.size < keys.size; page += 1) {
    const query: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
    const reply = yield* Effect.option(relay.signedGet(`/relay/v1/repositories?limit=100${query}`));
    if (reply._tag === "None") break;
    const decoded = decodeRepositories(reply.value.body);
    if (decoded._tag === "None") break;
    for (const { projectKey, name } of decoded.value.items) {
      if (keys.has(projectKey)) names.set(projectKey, name);
    }
    cursor = decoded.value.nextCursor;
    if (cursor === null) break;
  }
  return names;
});

export const approvalRequests = Effect.fn("BanneretApprovalRequests.run")(function* (
  relay: RelayEnrolment,
  enabled: Effect.Effect<boolean>,
  action: ApprovalRequestAction,
): Effect.fn.Return<ApprovalRequestResult> {
  if (!(yield* enabled)) return { kind: "off" };
  const reply = yield* Effect.result(
    action.kind === "list"
      ? relay.signedGet(
          `${path}?taskId=${encodeURIComponent(action.taskId)}&limit=50` +
            (action.cursor ? `&cursor=${encodeURIComponent(action.cursor)}` : ""),
        )
      : action.kind === "read"
        ? relay.signedGet(`${path}/${encodeURIComponent(action.id)}`)
        : relay.signedApprovalDecision(action.id, action.decision),
  );
  if (!(yield* enabled)) return { kind: "off" };
  if (reply._tag === "Failure") return refusal(reply.failure);
  if (action.kind === "list") {
    const page = decodePage(reply.success.body);
    if (
      page._tag === "None" ||
      page.value.items.some((request) => request.taskId !== action.taskId)
    )
      return { kind: "unavailable" };
    const { items, nextCursor } = page.value;
    const names = yield* repositoryNames(
      relay,
      new Set(items.map((request) => request.projectKey)),
    );
    if (!(yield* enabled)) return { kind: "off" };
    return {
      kind: "page",
      items: items.map((request) => view(request, names)),
      ...(nextCursor && { nextCursor }),
    };
  }
  const request = decodeRequest(reply.success.body);
  if (request._tag === "None" || request.value.id !== action.id) return { kind: "unavailable" };
  if (action.kind === "decide") return { kind: "request", value: { request: request.value } };
  const names = yield* repositoryNames(relay, new Set([request.value.projectKey]));
  if (!(yield* enabled)) return { kind: "off" };
  return { kind: "request", value: view(request.value, names) };
});

function view(request: ApprovalRequest, names: ReadonlyMap<string, string>) {
  const repository = names.get(request.projectKey);
  return { request, ...(repository && { repository }) };
}
