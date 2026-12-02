import { expect, it } from "vite-plus/test";
import { matchesReview, postsReview, reviewPullRequest } from "./reviewPr";

const pr = {
  tracker: "github",
  host: "github.com",
  repo: "example-org/example-app",
  number: 1,
  headSha: "a",
};

it("offers a post for a pull request on a tracker the Hub knows", () => {
  expect(postsReview(pr)).toBe(true);
  expect(postsReview({ ...pr, tracker: "gitlab", host: "gitlab.example.com" })).toBe(true);
  expect(postsReview({ ...pr, tracker: "unknown-tracker" })).toBe(false);
  expect(postsReview(undefined)).toBe(false);
});

it("reads GitHub and GitLab pull request links, nested groups included", () => {
  const board = (url: string, number: number) =>
    ({ url, number }) as Parameters<typeof reviewPullRequest>[0];
  expect(
    reviewPullRequest(board("https://github.com/example-org/example-app/pull/12", 12)),
  ).toEqual({ tracker: "github", host: "github.com", repo: "example-org/example-app" });
  const lab = board("https://gitlab.com/group/sub/app/-/merge_requests/7", 7);
  expect(reviewPullRequest(lab)).toEqual({
    tracker: "gitlab",
    host: "gitlab.com",
    repo: "group/sub/app",
  });
  expect(
    matchesReview(lab, {
      tracker: "gitlab",
      host: "gitlab.com",
      repo: "group/sub/app",
      number: 7,
      headSha: "a",
    }),
  ).toBe(true);
});
