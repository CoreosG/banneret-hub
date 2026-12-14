import type { AskPr, BanneretBoardPr } from "@t3tools/contracts";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";

/** Where a board pull request lives, as a review ask names it, read from its URL by the host's own rules. */
export function reviewPullRequest(pr: BanneretBoardPr) {
  const parsed = sourceControlClients.parseChangeRequestUrl(pr.url);
  return parsed && parsed.link.number === pr.number
    ? {
        tracker: String(parsed.definition.kind),
        host: parsed.link.host.toLowerCase(),
        repo: parsed.link.repository,
      }
    : undefined;
}
/** Keep short references unless the same number occurs in another repository. */
export function pullRequestRef(pr: BanneretBoardPr, peers: readonly BanneretBoardPr[]) {
  const number = "#" + pr.number;
  if (!peers.some((other) => other.number === pr.number && other.url !== pr.url)) return number;
  const source = reviewPullRequest(pr);
  if (!source) return pr.url;
  const samePath = peers.some(
    (other) =>
      other.number === pr.number &&
      other.url !== pr.url &&
      reviewPullRequest(other)?.repo === source.repo,
  );
  return (samePath ? source.host + "/" : "") + source.repo + number;
}

/**
 * A review the Hub can offer to post: one on a tracker it knows. The ask's host is another agent's word, so the
 * server posts only through the person's own login on that host.
 */
export const postsReview = (pr: AskPr | undefined) =>
  pr !== undefined && sourceControlClients.find(pr.tracker as never) !== undefined;
export function matchesReview(pr: BanneretBoardPr, ask: AskPr | undefined) {
  const where = reviewPullRequest(pr);
  return (
    ask !== undefined &&
    where !== undefined &&
    ask.number === pr.number &&
    ask.tracker === where.tracker &&
    ask.host.toLowerCase() === where.host &&
    ask.repo.toLowerCase() === where.repo.toLowerCase()
  );
}
