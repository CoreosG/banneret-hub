const assert = require("node:assert/strict");
const test = require("node:test");
const report = require("./report-main-typecheck.cjs");

const context = {
  repo: { owner: "example", repo: "hub" },
  sha: "1234567890123456789012345678901234567890",
  serverUrl: "https://github.example",
  runId: 42,
};

test("a main typecheck failure opens one issue for that revision", async () => {
  const issues = [];
  const github = {
    rest: {
      search: {
        issuesAndPullRequests: async ({ q }) => {
          assert.match(
            q,
            /repo:example\/hub is:issue in:title "Main typecheck failed at 123456789012"/,
          );
          return { data: { items: issues } };
        },
      },
      issues: { create: async (issue) => issues.push(issue) },
    },
  };
  await report(github, context);
  await report(github, context);

  assert.equal(issues.length, 1);
  assert.equal(issues[0].owner, "example");
  assert.equal(issues[0].repo, "hub");
  assert.match(issues[0].body, new RegExp(context.sha));
  assert.match(issues[0].body, /https:\/\/github\.example\/example\/hub\/actions\/runs\/42/);
});
