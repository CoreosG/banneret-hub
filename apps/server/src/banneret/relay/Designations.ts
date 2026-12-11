// Banneret Hub: a company's orchestrator designations on its relay (docs/banneret/relay-v1, "Orchestrator
// designations"). The relay holds one record per person and slot: which machine and thread hold the role. A
// relay without the routes answers 404 and reads as "no support": designations then stay on the machine.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { RelayEnrolment } from "./Enrolment.ts";
import { RelayCallError, type RelayReply } from "./RelayClient.ts";

const Holder = Schema.Struct({
  environmentId: Schema.String,
  threadId: Schema.String,
  settle: Schema.optional(Schema.Literal(true)),
});
export const RelayDesignation = Schema.Struct({
  slot: Schema.String,
  machineId: Schema.String,
  environmentId: Schema.String,
  threadId: Schema.String,
  revision: Schema.String,
  previous: Schema.optional(Holder),
});
export type RelayDesignation = typeof RelayDesignation.Type;
const Page = Schema.Struct({ items: Schema.Array(RelayDesignation) });
const MachinePage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      environmentId: Schema.String,
      label: Schema.String,
      connected: Schema.Boolean,
      revokedAt: Schema.optional(Schema.String),
    }),
  ),
  nextCursor: Schema.NullOr(Schema.String),
});

type Signing = Pick<RelayEnrolment, "signedGet" | "signedChat">;

/** The slot for a repository's project key (`sha256:<hex>`), or `main`. */
export const slotFor = (role: "main" | { readonly projectKey: string }) =>
  role === "main" ? "main" : `project-${role.projectKey.replace(/^sha256:/, "")}`;

const decodePage = Schema.decodeUnknownEffect(Page);
const decodeDesignation = Schema.decodeUnknownEffect(RelayDesignation);
const decodeMachines = Schema.decodeUnknownEffect(MachinePage);

const badReply = () =>
  new RelayCallError({
    status: 0,
    code: "bad_response",
    message: "The relay returned invalid orchestrator designations.",
    retryable: true,
  });

/** The person's records, or null when the relay has not built the routes. */
export const readRelayDesignations = Effect.fn("Banneret.readRelayDesignations")(function* (
  relay: Signing,
) {
  const reply = yield* relay.signedGet("/relay/v1/orchestrators").pipe(
    Effect.map((value) => ({ ok: true as const, value })),
    Effect.catchIf(
      (error) => error.status === 404 && error.code === "not_found",
      () => Effect.succeed({ ok: false as const }),
    ),
  );
  if (!reply.ok) return null;
  const page = yield* decodePage(reply.value.body).pipe(Effect.mapError(badReply));
  return page.items;
});

/** Names this machine and `threadId` as the holder, if the slot still has `revision` (null: empty). */
export const putRelayDesignation = Effect.fn("Banneret.putRelayDesignation")(function* (
  relay: Signing,
  slot: string,
  revision: string | null,
  threadId: string,
  settle = false,
) {
  // `signedChat` with the roles namespace signs any call under /relay/v1.
  const reply = yield* relay.signedChat(
    "PUT",
    `orchestrators/${slot}?revision=${revision ?? "absent"}`,
    { threadId, ...(settle ? { settle: true } : {}) },
    "roles",
  );
  return yield* decodeDesignation(reply.body).pipe(Effect.mapError(badReply));
});

export const deleteRelayDesignation = (relay: Signing, slot: string, revision: string) =>
  relay.signedChat("DELETE", `orchestrators/${slot}?revision=${revision}`, undefined, "roles");

/** Whether the relay refused because the slot's revision moved on. */
export const isStale = (error: RelayCallError) =>
  error.status === 412 && error.code === "revision_mismatch";

const isFull = (error: RelayCallError) => error.status === 409 && error.code === "capacity";

/**
 * Whether the relay said no to a record for good, so sending it again gets the same answer. A full list
 * is that whatever the reply's `retryable` says. A moved revision is not, as the next read has the new
 * one, nor is a refused sign-in, which is about the machine, nor a fault on the relay's side.
 */
export const isRefusal = (error: RelayCallError) =>
  isFull(error) ||
  (error.status >= 400 &&
    error.status < 500 &&
    error.status !== 401 &&
    !error.retryable &&
    !isStale(error));

/** What the person reads when the relay refuses the role they set. */
export const refusalNotice = (error: RelayCallError) =>
  `The relay refused this: ${isFull(error) ? "you have too many orchestrator records." : error.message}`;

const MACHINE_PAGES = 10;

/** The company's machines by environment id: their label and whether the relay heard them lately. */
export const readMachineStates = Effect.fn("Banneret.readMachineStates")(function* (
  relay: Pick<RelayEnrolment, "signedGet">,
) {
  const states = new Map<string, { readonly label: string; readonly connected: boolean }>();
  let cursor: string | null = null;
  for (let page = 0; page < MACHINE_PAGES; page += 1) {
    const query: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
    const reply: RelayReply = yield* relay.signedGet(`/relay/v1/machines?limit=100${query}`);
    const body: typeof MachinePage.Type = yield* decodeMachines(reply.body).pipe(
      Effect.mapError(badReply),
    );
    for (const machine of body.items)
      if (machine.revokedAt === undefined)
        states.set(machine.environmentId, {
          label: machine.label,
          connected: machine.connected,
        });
    cursor = body.nextCursor;
    if (cursor === null) break;
  }
  return states;
});
