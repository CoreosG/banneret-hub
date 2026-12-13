// oxlint-disable effecttsgo/global-date -- the shared fold formats deadlines from its input timestamps.
import {
  clockState,
  leaseClock,
  leaseHolderKind,
  readLeaseClockPolicy,
  type LeaseClockPolicy,
  type LeaseTakeoverNotice,
} from "./leaseClocks.ts";

// The lease protocol on a work tracker (docs/banneret/relay-v1/README.md, "Lease protocol"): the `claim:` and
// `release:` comment lines, the claim label, and the fold that turns an issue's comments,
// assignees and labels into who holds it. Pure and dependency free: the Hub server, the fake relay and the
// fold fixtures in docs/banneret/relay-v1/fixtures/lease-fold/ all run this one copy.

/** One reason a person may pick when releasing a task (relay-v1 `ReleaseReasonEntry`). */
export interface LeaseReasonEntry {
  readonly id: string;
  /** Shown exactly as given. */
  readonly label: string;
  /** Whether the release form starts with "free to continue" on. */
  readonly freeToContinueDefault: boolean;
}

/**
 * The reasons the Hub offers until it reads `release.reasons` from the relay's workflow document. A release
 * reason is an open token: the fold reads any token written on line 1, and line 1 text that is not a token
 * reads as `other`. `other` is never listed and always accepted.
 */
const SHIPPED_RELEASE_REASONS: ReadonlyArray<LeaseReasonEntry> = [
  { id: "done", label: "Done", freeToContinueDefault: false },
  { id: "blocked", label: "Blocked", freeToContinueDefault: true },
  { id: "handing_over", label: "Handing over", freeToContinueDefault: true },
  { id: "out_of_usage", label: "Out of usage", freeToContinueDefault: true },
  { id: "wrong_approach", label: "Wrong approach", freeToContinueDefault: false },
  { id: "duplicate", label: "Duplicate", freeToContinueDefault: false },
  { id: "deprioritised", label: "Deprioritised", freeToContinueDefault: false },
];

/** The company's list when its workflow document has one, else the shipped list. */
export const offeredReleaseReasons = (
  listed: ReadonlyArray<LeaseReasonEntry> | null | undefined,
): ReadonlyArray<LeaseReasonEntry> => listed ?? SHIPPED_RELEASE_REASONS;

/** The shape of an open token (relay-v1 `OpenToken`): a lower-case letter, then up to 31 of `a-z0-9_`. */
export const RELEASE_TOKEN = /^[a-z][a-z0-9_]{0,31}$/;

/**
 * Written only by the Hub itself, never offered to a person. In a comment they withdraw the author's own claim;
 * they are never a release reason, so they never reach `lastRelease` or the feed.
 */
const LEASE_SYSTEM_REASONS = ["lost_claim", "take_failed"] as const;
export type LeaseSystemReason = (typeof LEASE_SYSTEM_REASONS)[number];

/**
 * The agent tools the Hub serves over MCP (docs/banneret/agents.md). A relay enables each one by naming it in
 * its capabilities `mcpTools`; the Hub keeps its own description and schema.
 */
const BANNERET_CHAT_READ_TOOLS = [
  "banneret_chat_read",
  "banneret_chat_search",
  "banneret_chat_handles",
] as const;
export const BANNERET_CHAT_WRITE_TOOLS = [
  "banneret_chat_post",
  "banneret_chat_reply",
  "banneret_chat_progress",
  "banneret_handoff_offer",
  "banneret_chat_ask",
  "banneret_agent_ask",
  "banneret_agent_answer",
  "banneret_chat_inbox",
] as const;
export const BANNERET_CHAT_TOOLS = [
  ...BANNERET_CHAT_READ_TOOLS,
  ...BANNERET_CHAT_WRITE_TOOLS,
] as const;
export const BANNERET_POOL_TOOLS = [
  "banneret_pool_status",
  "banneret_sandbox_request",
  "banneret_sandbox_status",
  "banneret_sandbox_cancel",
] as const;
export const BANNERET_AGENT_TOOLS = [
  ...BANNERET_CHAT_TOOLS,
  ...BANNERET_POOL_TOOLS,
  "banneret_board",
  "banneret_needs",
  "banneret_task",
  "banneret_lease_check",
  "banneret_lease_take",
  "banneret_lease_release",
  "banneret_lease_withdraw",
  "banneret_team",
] as const;
export type BanneretAgentToolName = (typeof BANNERET_AGENT_TOOLS)[number];

export const LEASE_LABEL_CLAIMED = "claimed";
/** How long tracker state may disagree with the comments before the lease reads as `incomplete`. */
const LEASE_SETTLE_MS = 60_000;
/** The note after line 1 of a release, in UTF-8 bytes. */
export const LEASE_NOTE_MAX_BYTES = 2_048;
/** `reasonText`, in characters (Unicode code points). */
export const LEASE_REASON_TEXT_MAX = 200;
const LEASE_FREE_TO_CONTINUE = "free to continue";
const SEPARATOR = " · ";

export interface LeaseComment {
  /**
   * The tracker's comment id. On GitHub this is the numeric REST id (`databaseId`, the number in
   * `#issuecomment-<id>`), never the GraphQL node id, so every reader breaks a same-second tie the same way.
   */
  readonly id: string;
  /** The author's login, or null for a deleted account. */
  readonly author: string | null;
  readonly createdAt: string;
  /**
   * When the comment was last edited (equal to `createdAt` when it never was). A `claim:` or `release:` comment
   * edited after it was written is ignored: anyone with write access can edit another person's comment.
   */
  readonly updatedAt: string;
  readonly body: string;
  /** Supplied by trusted relay history, never decoded from the tracker comment body. */
  readonly takeoverAttestation?: LeaseTakeoverAttestation;
}

export interface LeaseTakeoverAttestation {
  readonly commentId: string;
  readonly acceptedAt: string;
  readonly deadline: string;
  readonly policy: LeaseClockPolicy;
}

export const LEASE_TAKEOVER_PATH = "/relay/v1/leases/takeover";
export const LEASE_TAKEOVER_HISTORY_FLAG = "lease_takeover_history";

export function readLeaseTakeoverAttestation(value: unknown): LeaseTakeoverAttestation | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { commentId, acceptedAt, deadline, policy: rawPolicy } = value as Record<string, unknown>;
  const policy = readLeaseClockPolicy(rawPolicy);
  if (
    !policy ||
    typeof commentId !== "string" ||
    commentId === "" ||
    typeof acceptedAt !== "string" ||
    typeof deadline !== "string" ||
    !Number.isFinite(Date.parse(acceptedAt)) ||
    Date.parse(deadline) !== Date.parse(acceptedAt) + policy.objectionSeconds * 1000
  )
    return undefined;
  return { commentId, acceptedAt, deadline, policy };
}

export interface LeaseFoldInput {
  readonly comments: ReadonlyArray<LeaseComment>;
  /** Logins assigned now. */
  readonly assignees: ReadonlyArray<string>;
  /** Label names on the issue now. */
  readonly labels: ReadonlyArray<string>;
  /** Logins holding the founder role; their release frees someone else's lease. */
  readonly founders: ReadonlyArray<string>;
  readonly now: string;
  readonly leaseTakeover?: LeaseClockPolicy;
  /** The label that marks a claimed issue; `claimed` without a company setting. */
  readonly claimLabel?: string;
}

/** `active` and `conflict` follow the comments; the relay ages `active` into `stale` and `expired`. */
export type LeaseFoldState = "active" | "conflict" | "incomplete" | "stale" | "expired";

export interface LeaseFoldLease {
  readonly holder: string;
  readonly state: LeaseFoldState;
  /** When the holder's claim was posted; null when no claim comment backs the lease (a leftover assignee). */
  readonly since: string | null;
  /** Logins of every standing claim, earliest first. The holder is first; more than one is a conflict. */
  readonly claimants: ReadonlyArray<string>;
}

/** One counted release, in comment order: what the feed's `released` entries are made from. */
export interface LeaseRelease {
  readonly by: string;
  /** Whose claim it ended. Differs from `by` only for a founder release. */
  readonly holder: string;
  readonly at: string;
  readonly reason: string;
  /** As written on line 1. */
  readonly freeToContinue: boolean;
  readonly reasonText?: string;
  readonly note?: string;
}

export interface LeaseLastRelease {
  readonly by: string;
  readonly at: string;
  readonly reason: string;
  /** Written as free to continue, and nobody is assigned now. */
  readonly freeToContinue: boolean;
  readonly reasonText?: string;
  readonly note?: string;
}

export interface LeaseFoldResult {
  readonly sandboxAgent?: string;
  /** Null means free. */
  readonly lease: LeaseFoldLease | null;
  /** The latest counted release, while no claim stands. A withdrawn claim does not hide it. */
  readonly lastRelease: LeaseLastRelease | null;
  readonly releases: ReadonlyArray<LeaseRelease>;
  readonly takeover?: LeaseTakeoverNotice;
  readonly takeoverEvents?: ReadonlyArray<LeaseTakeoverEvent>;
  readonly timing?: {
    readonly kind: ReturnType<typeof leaseHolderKind>;
    readonly agent?: string;
    readonly lastSignalAt: number;
    readonly staleAt?: number;
    readonly expiresAt?: number;
  };
}

export interface LeaseTakeoverEvent {
  readonly id: string;
  readonly kind: "takeover_notice" | "takeover_objection" | "takeover_completed";
  readonly by: string;
  readonly at: string;
}

export type LeaseLine =
  | { readonly kind: "takeover"; readonly login: string; readonly agent: string }
  | { readonly kind: "claim"; readonly login: string; readonly agent?: string }
  | {
      readonly kind: "release";
      readonly reason: string;
      readonly freeToContinue: boolean;
      readonly reasonText?: string;
      readonly note?: string;
    }
  | { readonly kind: "withdraw"; readonly reason: LeaseSystemReason };

const LOGIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const AGENT = /^[A-Za-z0-9._-]{1,64}$/;
// Control characters other than tab and newline never survive into text a client shows.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F]/g;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const isReleaseToken = (value: string) => RELEASE_TOKEN.test(value);
const isSystemReason = (value: string): value is LeaseSystemReason =>
  (LEASE_SYSTEM_REASONS as ReadonlyArray<string>).includes(value);

const clean = (text: string) => text.replace(/\r/g, "").replace(CONTROL, "");

/** At most `max` code points. */
export const capCodePoints = (text: string, max: number): string => {
  const points = Array.from(text);
  return points.length <= max ? text : points.slice(0, max).join("");
};

export const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

/** At most `max` UTF-8 bytes, cut on a code point. */
export const capUtf8 = (text: string, max: number): string => {
  if (utf8Length(text) <= max) return text;
  let out = "";
  let used = 0;
  for (const point of text) {
    const size = utf8Length(point);
    if (used + size > max) break;
    out += point;
    used += size;
  }
  return out;
};

/**
 * Reads line 1 of a comment. Returns null for a comment that is not part of the protocol. A claim's login is
 * returned as written; the fold checks it against the comment's author.
 */
export const parseLeaseLine = (body: string): LeaseLine | null => {
  const text = clean(body);
  const newline = text.indexOf("\n");
  const first = (newline < 0 ? text : text.slice(0, newline)).trim();
  if (first.startsWith("claim:")) {
    const rest = first.slice("claim:".length).trim();
    const slash = rest.indexOf("/");
    const login = slash < 0 ? rest : rest.slice(0, slash);
    const agent = slash < 0 ? undefined : rest.slice(slash + 1);
    if (!LOGIN.test(login)) return null;
    if (agent !== undefined && !AGENT.test(agent)) return null;
    return agent === undefined ? { kind: "claim", login } : { kind: "claim", login, agent };
  }
  if (first.startsWith("takeover:")) {
    const [login, agent, extra] = first.slice("takeover:".length).trim().split("/");
    return login && agent && extra === undefined && LOGIN.test(login) && AGENT.test(agent)
      ? { kind: "takeover", login, agent }
      : null;
  }
  if (!first.startsWith("release:")) return null;
  let rest = first.slice("release:".length).trim();
  let freeToContinue = false;
  const suffix = /(?:^|\s*·\s*)free to continue$/i;
  if (suffix.test(rest)) {
    freeToContinue = true;
    rest = rest.replace(suffix, "").trim();
  }
  const dot = rest.indexOf("·");
  const token = (dot < 0 ? rest : rest.slice(0, dot)).trim();
  const extra = dot < 0 ? "" : rest.slice(dot + 1).trim();
  if (isSystemReason(token)) return { kind: "withdraw", reason: token };
  const known = isReleaseToken(token);
  const rawText = known ? extra : rest;
  const reasonText = capCodePoints(rawText.replace(/\s+/g, " ").trim(), LEASE_REASON_TEXT_MAX);
  const note =
    newline < 0 ? "" : capUtf8(text.slice(newline + 1).trim(), LEASE_NOTE_MAX_BYTES).trim();
  return {
    kind: "release",
    reason: known ? token : "other",
    freeToContinue,
    ...(reasonText === "" ? {} : { reasonText }),
    ...(note === "" ? {} : { note }),
  };
};

export const formatClaimLine = (login: string, agent: string): string => `claim: ${login}/${agent}`;

export const formatTakeoverComment = (login: string, requestId: string): string =>
  `takeover: ${login}/person\nTakeover request: ${requestId}`;

export const takeoverRequestId = (body: string): string | undefined =>
  /^Takeover request: ([a-f0-9-]{36})$/.exec(clean(body).split("\n")[1] ?? "")?.[1];

export const formatWithdrawLine = (reason: LeaseSystemReason, text?: string): string =>
  text === undefined || text === ""
    ? `release: ${reason}`
    : `release: ${reason}${SEPARATOR}${text}`;

export interface ReleaseCommentInput {
  readonly reason: string;
  /** Required for `other`; one line. */
  readonly reasonText?: string | undefined;
  readonly freeToContinue: boolean;
  readonly note?: string | undefined;
  /** Issue keys of follow-up work, as the tracker writes them (`#51`). */
  readonly followUps?: ReadonlyArray<string> | undefined;
}

/**
 * Why a release comment cannot be written as asked, or null when it can. With `offered`, the reason must be
 * on that list or `other`; without it, any token reads back, which is all the comment itself needs.
 */
export const checkReleaseComment = (
  input: ReleaseCommentInput,
  offered?: ReadonlyArray<Pick<LeaseReasonEntry, "id">>,
): string | null => {
  if (!isReleaseToken(input.reason) || isSystemReason(input.reason))
    return `"${input.reason}" is not a release reason.`;
  if (
    offered !== undefined &&
    input.reason !== "other" &&
    !offered.some((entry) => entry.id === input.reason)
  )
    return `"${input.reason}" is not a release reason here. Use one of: ${[...offered.map((entry) => entry.id), "other"].join(", ")}.`;
  const text = input.reasonText?.trim() ?? "";
  if (input.reason === "other" && text === "") return "Say why when the reason is Other.";
  if (/[\r\n]/.test(text)) return "The reason text must be one line.";
  if (Array.from(text).length > LEASE_REASON_TEXT_MAX)
    return `The reason text is longer than ${LEASE_REASON_TEXT_MAX} characters.`;
  if (/free to continue$/i.test(text)) return 'The reason text cannot end with "free to continue".';
  const note = releaseNote(input);
  if (utf8Length(note) > LEASE_NOTE_MAX_BYTES)
    return `The note is longer than ${LEASE_NOTE_MAX_BYTES} bytes.`;
  if (input.followUps?.some((key) => !/^[A-Za-z0-9#._/-]{1,100}$/.test(key)) === true)
    return "A follow-up must be an issue key such as #51.";
  return null;
};

const releaseNote = (input: ReleaseCommentInput) => {
  const note = clean(input.note ?? "").trim();
  const followUps =
    input.followUps === undefined || input.followUps.length === 0
      ? ""
      : `Follow-ups: ${input.followUps.join(", ")}`;
  return [note, followUps].filter((part) => part !== "").join("\n");
};

/** Line 1, then the note. Call `checkReleaseComment` first. */
export const formatReleaseComment = (input: ReleaseCommentInput): string => {
  const text = input.reasonText?.trim() ?? "";
  const line =
    `release: ${input.reason}` +
    (text === "" ? "" : `${SEPARATOR}${text}`) +
    (input.freeToContinue ? `${SEPARATOR}${LEASE_FREE_TO_CONTINUE}` : "");
  const note = releaseNote(input);
  return note === "" ? line : `${line}\n${note}`;
};

const compareIds = (a: string, b: string) => {
  const numeric = /^\d+$/;
  if (numeric.test(a) && numeric.test(b)) {
    const left = a.replace(/^0+(?=\d)/, "");
    const right = b.replace(/^0+(?=\d)/, "");
    if (left.length !== right.length) return left.length - right.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
};

const attestationFor = (comment: LeaseComment) => {
  const attestation = readLeaseTakeoverAttestation(comment.takeoverAttestation);
  return attestation?.commentId === comment.id &&
    Date.parse(attestation.acceptedAt) >= Date.parse(comment.createdAt) &&
    parseLeaseLine(comment.body)?.kind === "takeover"
    ? attestation
    : undefined;
};

interface Claim {
  readonly id: string;
  readonly agent?: string;
  readonly login: string;
  readonly at: string;
  readonly transferred?: true;
}

/**
 * The fold (README, "Lease protocol"): the holder is the earliest standing claim, ordered by `createdAt` then
 * comment id; an edited claim or release is ignored; a counted release or the author's withdrawal ends a claim; more than one standing claim is a conflict.
 */
export const foldLeaseWithClaim = (
  input: LeaseFoldInput,
  onTransition?: (comment: LeaseComment, holder: string, release?: LeaseRelease) => void,
  /** A losing claimant withdrew while this winning claim still stood. */
  onLostClaim?: (login: string, winningClaimId: string) => void,
): LeaseFoldResult & {
  readonly claim?: { readonly id: string; readonly agent?: string };
  /** Logins whose claim a takeover ended. They may still be assigned on the tracker. */
  readonly displaced: ReadonlyArray<string>;
} => {
  const comments = input.comments
    .map((comment, index) => {
      const attestation = attestationFor(comment);
      return {
        comment,
        index,
        attestation,
        at: Date.parse(attestation?.acceptedAt ?? comment.createdAt),
      };
    })
    .sort((a, b) => a.at - b.at || compareIds(a.comment.id, b.comment.id) || a.index - b.index);
  const standing: Claim[] = [];
  const releases: LeaseRelease[] = [];
  let lastEventAt: string | null = null;
  let lastRelease: { release: LeaseRelease; holderSince: string } | null = null;
  // Logins whose claim ended by a counted release or a withdrawal: evidence the protocol was used for them.
  const ended: string[] = [];
  const displaced: string[] = [];

  const policy = input.leaseTakeover;
  const clock = policy && leaseClock(policy);
  const takeoverRules =
    policy !== undefined || comments.some(({ attestation }) => attestation !== undefined);
  const signals = new Map<string, number>();
  const takeoverEvents: LeaseTakeoverEvent[] = [];
  let pending: { comment: LeaseComment; by: string; agent: string; deadline: number } | undefined;
  const signalOf = (claim: Claim) =>
    Math.max(Date.parse(claim.at), signals.get(claim.login.toLowerCase()) ?? 0);
  const transfer = (at: number) => {
    if (!pending || at < pending.deadline) return;
    const { comment, by, agent, deadline } = pending;
    const since = new Date(deadline).toISOString();
    const previous = standing.shift();
    if (previous) displaced.push(previous.login);
    const duplicate = indexOf(by);
    if (duplicate >= 0) standing.splice(duplicate, 1);
    standing.unshift({ id: comment.id, login: by, agent, at: since, transferred: true });
    lastEventAt = since;
    takeoverEvents.push({ id: comment.id, kind: "takeover_completed", by, at: since });
    pending = undefined;
  };
  const now = Date.parse(input.now);
  const indexOf = (login: string) => standing.findIndex((claim) => same(claim.login, login));
  for (const { comment, at, attestation } of comments) {
    if (!Number.isFinite(at)) continue;
    if (takeoverRules && at > now) break;
    transfer(at);
    const author = comment.author;
    if (author === null) continue;
    const line = parseLeaseLine(comment.body);
    const edited = Date.parse(comment.updatedAt) > Date.parse(comment.createdAt);
    const holder = standing[0];
    if (line?.kind === "takeover") {
      const held = holder ? leaseHolderKind(holder.agent) : "unknown";
      if (
        attestation &&
        !edited &&
        !pending &&
        holder &&
        standing.length === 1 &&
        !same(holder.login, author) &&
        same(author, line.login) &&
        line.agent === "person" &&
        held !== "unknown" &&
        // Tracker signals only. A relay also weighs an agent's heartbeats before it attests.
        clockState(at, leaseClock(attestation.policy)(held, signalOf(holder))) !== "active"
      ) {
        pending = {
          comment,
          by: author,
          agent: line.agent,
          deadline: Date.parse(attestation.deadline),
        };
        takeoverEvents.push({
          id: comment.id,
          kind: "takeover_notice",
          by: author,
          at: attestation.acceptedAt,
        });
      }
      continue;
    }
    if (!edited || line === null) {
      signals.set(author.toLowerCase(), at);
      if (
        pending &&
        holder &&
        same(holder.login, author) &&
        (line === null || line.kind === "release" || line.kind === "withdraw")
      ) {
        takeoverEvents.push({
          id: pending.comment.id,
          kind: "takeover_objection",
          by: author,
          at: comment.createdAt,
        });
        pending = undefined;
      }
    }
    if (line === null || edited) continue;
    if (line.kind === "claim") {
      if (!same(line.login, author) || indexOf(author) >= 0) continue;
      if (!standing.length) onTransition?.(comment, author);
      standing.push({
        id: comment.id,
        login: author,
        at: comment.createdAt,
        ...(line.agent && { agent: line.agent }),
      });
      lastEventAt = comment.createdAt;
      continue;
    }
    const own = indexOf(author);
    if (line.kind === "withdraw" || (own > 0 && line.kind === "release")) {
      if (own < 0) continue;
      if (own > 0 && holder && line.kind === "withdraw" && line.reason === "lost_claim") {
        onLostClaim?.(author, holder.id);
      }
      ended.push(author);
      standing.splice(own, 1);
      lastEventAt = comment.createdAt;
      continue;
    }
    if (holder === undefined) continue;
    const founder = !takeoverRules && input.founders.some((login) => same(login, author));
    if (own !== 0 && !founder) continue;
    standing.shift();
    ended.push(holder.login);
    const release: LeaseRelease = {
      by: author,
      holder: holder.login,
      at: comment.createdAt,
      reason: line.reason,
      freeToContinue: line.freeToContinue,
      ...(line.reasonText === undefined ? {} : { reasonText: line.reasonText }),
      ...(line.note === undefined ? {} : { note: line.note }),
    };
    onTransition?.(comment, holder.login, release);
    releases.push(release);
    lastRelease = { release, holderSince: holder.at };
    lastEventAt = comment.createdAt;
  }

  transfer(now);
  const settled = (at: string | null) => at === null || now - Date.parse(at) >= LEASE_SETTLE_MS;
  const assigned = (login: string) => input.assignees.some((name) => same(name, login));
  const claimLabel = input.claimLabel ?? LEASE_LABEL_CLAIMED;
  const claimedLabel = input.labels.some((name) => same(name, claimLabel));

  let lease: LeaseFoldLease | null = null;
  const first = standing[0];
  const timing = policy &&
    first && {
      kind: leaseHolderKind(first.agent),
      ...(first.agent && { agent: first.agent }),
      lastSignalAt: signalOf(first),
      ...clock?.(leaseHolderKind(first.agent), signalOf(first)),
    };
  if (first !== undefined) {
    const claimants = standing.map((claim) => claim.login);
    const agrees = first.transferred || (assigned(first.login) && claimedLabel);
    lease = {
      holder: first.login,
      state:
        standing.length > 1
          ? "conflict"
          : agrees || !settled(first.at)
            ? clockState(
                now,
                timing?.staleAt !== undefined && timing.expiresAt !== undefined
                  ? { staleAt: timing.staleAt, expiresAt: timing.expiresAt }
                  : undefined,
              )
            : "incomplete",
      since: first.at,
      claimants,
    };
  } else {
    // No claim stands. The tracker still shows the protocol only when a release or withdrawal is unfinished
    // (the ended claimant is still assigned) or the `claimed` label is left behind. A plain assignee with
    // neither is an assignment made outside the protocol: not a lease.
    const released = lastRelease?.release.holder ?? null;
    const endedAssignee = input.assignees.find((name) => ended.some((login) => same(login, name)));
    const residue =
      released !== null && assigned(released)
        ? released
        : (endedAssignee ?? (claimedLabel ? (input.assignees[0] ?? released) : null));
    if (residue !== null && settled(lastEventAt)) {
      lease = {
        holder: residue,
        state: "incomplete",
        since:
          released !== null && same(residue, released) ? (lastRelease?.holderSince ?? null) : null,
        claimants: [],
      };
    }
  }

  return {
    ...(first && { claim: { id: first.id, ...(first.agent && { agent: first.agent }) } }),
    ...(first?.agent?.startsWith("sandbox-") && { sandboxAgent: first.agent }),
    lease,
    lastRelease:
      first !== undefined || lastRelease === null
        ? null
        : {
            by: lastRelease.release.by,
            at: lastRelease.release.at,
            reason: lastRelease.release.reason,
            freeToContinue: lastRelease.release.freeToContinue && input.assignees.length === 0,
            ...(lastRelease.release.reasonText === undefined
              ? {}
              : { reasonText: lastRelease.release.reasonText }),
            ...(lastRelease.release.note === undefined ? {} : { note: lastRelease.release.note }),
          },
    releases,
    displaced,
    ...(timing && { timing }),
    ...(pending && {
      takeover: { by: pending.by, deadline: new Date(pending.deadline).toISOString() },
    }),
    ...(takeoverEvents.length > 0 && { takeoverEvents }),
  };
};

export const foldLease = (...args: Parameters<typeof foldLeaseWithClaim>): LeaseFoldResult => {
  const { claim: _claim, displaced: _displaced, ...result } = foldLeaseWithClaim(...args);
  return result;
};
