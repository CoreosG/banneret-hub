// Banneret Hub: whether a thread is "linked": started by another machine's agent, so it gets no memory,
// no tool levels and no plugin session here. A thread moved here over a full-access link, or one its person
// adopted, is the person's own: it counts as a local thread. A moved thread from a link below full access
// stays fenced until it is adopted (linkOriginIsFenced).
import {
  isMovedThreadId,
  linkOriginIsFenced,
  type OrchestrationV2LinkOrigin,
} from "@t3tools/contracts";

export const isLinkedThread = (thread: {
  readonly id: string;
  readonly linkOrigin?: OrchestrationV2LinkOrigin | null | undefined;
}) =>
  thread.linkOrigin != null &&
  !(isMovedThreadId(thread.id) && !linkOriginIsFenced(thread.linkOrigin));
