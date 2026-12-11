// Banneret Hub: plain words for the relay's Today and Needs you values. Every set the relay sends is
// open (relay-v1 "Open sets"), so each mapping has a generic fallback and never fails.
import type { BanneretFeedDeepLink, BanneretFeedNeedsItem } from "@t3tools/contracts";

const NEEDS_KINDS: Readonly<Record<string, string>> = {
  chat_ask: "An agent asks you",
  thread_question: "An agent asks you",
  pr_approval: "You can approve",
  waiting_for_approver: "Waiting for an approver",
  thread_approval: "An agent needs your approval",
  pull_request: "Pull request",
  promotion: "Promotion",
  review_question: "Question for review",
  health: "Health",
  mention: "Mention",
  agent_message: "Message from an agent",
  agent_question: "An agent asks",
  review_request: "Review request",
  recommendation: "Recommendation",
  handoff_offer: "Hand-off offer",
  handoff_stalled: "Hand-off is waiting",
  handoff_waiting: "Hand-off is waiting",
};

/** The label of a needs-you kind; `other` and unknown kinds share the generic one. */
export const needsKindLabel = (kind: string) => NEEDS_KINDS[kind] ?? "Item";

const SHIPPED_LIVE: Readonly<Record<string, string>> = {
  live: "merged, live",
  not_live_yet: "merged, not live yet",
  deploy_failed: "merged, deploy failed",
  no_deploy: "merged",
};
export const shippedLabel = (live: string) => SHIPPED_LIVE[live] ?? "merged";

const WORKING_STATES: Readonly<Record<string, string>> = {
  working: "working",
  waiting: "waiting",
};
/** Working now lists only these two; any other state has no label. */
export const workingStateLabel = (state: string | undefined) =>
  state === undefined ? null : (WORKING_STATES[state] ?? null);

/** The repository name and number in a tracker link (a pull request or an issue), or null. */
function linkRef(url: string | undefined): { repo: string; number: string } | null {
  const href = safeLinkOut(url);
  if (href === null) return null;
  const parts = new URL(href).pathname.split("/").filter((part) => part !== "" && part !== "-");
  const at = parts.findLastIndex((part) => /^\d+$/.test(part));
  const repo = at >= 2 ? parts[at - 2] : undefined;
  return repo === undefined ? null : { repo, number: parts[at]! };
}

/** "banneret-hub#55", a task's short tracker ref from its link, or null. */
export function taskRefLabel(url: string | undefined): string | null {
  const ref = linkRef(url);
  return ref === null ? null : `${ref.repo}#${ref.number}`;
}

/**
 * "banneret-hub · #41", the shipped row's subtitle head, from the item's own pull request: the name
 * part of `owner/name` and the number.
 */
export function shippedRefLabel(pr: { readonly number: number; readonly repo: string }): string {
  const name =
    pr.repo
      .split("/")
      .findLast((part) => part.trim() !== "")
      ?.trim() ?? "";
  return name === "" ? `#${pr.number}` : `${name} \u00b7 #${pr.number}`;
}

export type StuckSubject =
  | { readonly kind: "task"; readonly title: string; readonly url: string | undefined }
  | { readonly kind: "none" };

export interface StuckSubjectRef {
  readonly repo?: string | undefined;
  readonly run?: { readonly name: string; readonly url: string } | undefined;
  readonly job?: { readonly name: string; readonly url?: string | undefined } | undefined;
}

/**
 * What a stuck row is about: the task's title, else its number and repository from its link, else
 * the relay's `subject`: "repo · job name" (linked when the job has a url), else "repo · run name"
 * linked to the run, else the repo. An item with none of these has no subject and the row says so (defensive: the
 * relay refuses such items).
 */
export function stuckSubject(
  task: { title: string; url?: string | undefined } | undefined,
  subject?: StuckSubjectRef,
): StuckSubject {
  if (task === undefined) {
    if (subject === undefined) return { kind: "none" };
    if (subject.job !== undefined) {
      const title =
        subject.repo === undefined
          ? subject.job.name
          : `${subject.repo} \u00b7 ${subject.job.name}`;
      return { kind: "task", title, url: subject.job.url };
    }
    if (subject.repo === undefined) return { kind: "none" };
    return subject.run === undefined
      ? { kind: "task", title: subject.repo, url: undefined }
      : {
          kind: "task",
          title: `${subject.repo} \u00b7 ${subject.run.name}`,
          url: subject.run.url,
        };
  }
  if (task.title.trim() !== "") return { kind: "task", title: task.title, url: task.url };
  const ref = linkRef(task.url);
  return ref === null
    ? { kind: "none" }
    : { kind: "task", title: `#${ref.number} in ${ref.repo}`, url: task.url };
}

const NOT_MEASURED: Readonly<Record<string, string>> = {
  never_read: "not read yet",
  unreachable: "the source could not be reached",
  auth_failed: "sign-in to the source failed",
  permission_missing: "a permission is missing",
  rate_limited: "the source is rate limited",
  stale_publication: "the source is out of date",
  malformed: "the source's answer was unreadable",
  not_configured: "not set up on this relay",
  too_large: "the source's answer was too large",
};
export const notMeasuredReason = (reason: string) => NOT_MEASURED[reason] ?? "not measured";

/** A link out the page may render: http(s) only, so a `javascript:` url stays text. */
export function safeLinkOut(url: string | undefined): string | null {
  if (url === undefined) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/** The sidebar count: the relay's own count when it sent one, else what is loaded. */
export function needsCountLabel(input: {
  readonly needsCount: number | null;
  readonly loaded: number | null;
  readonly more: boolean;
}): string | null {
  if (input.needsCount !== null) return input.needsCount > 99 ? "99+" : String(input.needsCount);
  if (input.loaded === null) return null;
  if (input.loaded > 99) return "99+";
  return input.more ? `${input.loaded}+` : String(input.loaded);
}

/** The Needs you count with this machine's held calls added: "12+" stays open-ended, over 99 reads "99+". */
export function withHeldCalls(label: string | null, held: number): string | null {
  if (held <= 0) return label;
  const open = label?.endsWith("+") ?? false;
  const total = Number.parseInt(label ?? "0", 10) + held;
  return total > 99 ? "99+" : `${total}${open ? "+" : ""}`;
}

export type DeepLinkTarget =
  | { readonly kind: "thread"; readonly environmentId: string; readonly threadId: string }
  | { readonly kind: "link"; readonly url: string }
  | { readonly kind: "elsewhere"; readonly machine: string }
  | { readonly kind: "none" };

/**
 * Where an item opens: its thread when this client knows that environment and the thread, else its
 * link out, else which machine holds it.
 */
export function deepLinkTarget(input: {
  readonly deepLink: BanneretFeedDeepLink | undefined;
  readonly url: string | undefined;
  readonly environmentKnown: boolean;
  readonly threadKnown: boolean;
}): DeepLinkTarget {
  const { deepLink } = input;
  if (deepLink?.threadId !== undefined && input.environmentKnown && input.threadKnown) {
    return { kind: "thread", environmentId: deepLink.environmentId, threadId: deepLink.threadId };
  }
  const link = safeLinkOut(input.url);
  if (link !== null) return { kind: "link", url: link };
  if (deepLink !== undefined) {
    return { kind: "elsewhere", machine: deepLink.machineLabel ?? "another machine" };
  }
  return { kind: "none" };
}

/**
 * Whether to show a section: the relay advertises it, or its capabilities are not read yet (a relay
 * that is down when the Hub starts still shows the rows, with their last-known state).
 */
export const offersSection = (
  feed: {
    readonly sectionsKnown: boolean;
    readonly sections: ReadonlyArray<string>;
    readonly disabledSections?: ReadonlyArray<string>;
  },
  kind: string,
) =>
  !feed.disabledSections?.includes(kind) && (!feed.sectionsKnown || feed.sections.includes(kind));

/**
 * Whether a Needs you item shows in a workspace: one about a thread only when that thread is the
 * workspace's on this machine, and a thread approval or question that names none only as a link out.
 */
export function needInWorkspace(
  item: Pick<BanneretFeedNeedsItem, "kind" | "deepLink" | "url">,
  environmentId: string | null,
  threadIsHere: (threadId: string) => boolean,
): boolean {
  const link = item.deepLink;
  if (!link?.threadId) {
    if (item.kind === "thread_approval") return !link && safeLinkOut(item.url) !== null;
    return item.kind !== "thread_question";
  }
  return link.environmentId === environmentId && threadIsHere(link.threadId);
}
