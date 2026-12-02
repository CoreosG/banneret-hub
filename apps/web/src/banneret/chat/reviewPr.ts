import type { AskPr, BanneretBoardPr } from "@t3tools/contracts";

/** Where a board pull request lives, as a review ask names it. Only GitHub links are read for now. */
export function reviewPullRequest(pr: BanneretBoardPr) {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/i.exec(pr.url);
  return match && Number(match[2]) === pr.number
    ? { tracker: "github", host: "github.com", repo: match[1]! }
    : undefined;
}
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
