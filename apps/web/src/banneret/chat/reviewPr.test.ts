import { expect, it } from "vite-plus/test";
import { postsToGitHub } from "./reviewPr";

const pr = {
  tracker: "github",
  host: "github.com",
  repo: "example-org/example-app",
  number: 1,
  headSha: "a",
};

it("offers a post only for a github.com pull request", () => {
  expect(postsToGitHub(pr)).toBe(true);
  expect(postsToGitHub({ ...pr, host: "GitHub.com" })).toBe(true);
  expect(postsToGitHub({ ...pr, host: "github.example.com" })).toBe(false);
  expect(postsToGitHub({ ...pr, tracker: "gitlab" })).toBe(false);
  expect(postsToGitHub(undefined)).toBe(false);
});
