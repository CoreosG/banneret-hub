const assert = require("node:assert/strict");
const test = require("node:test");
const report = require("./report-main-failure.cjs");

const context = {
  repo: { owner: "example", repo: "hub" },
  sha: "1234567890123456789012345678901234567890",
  serverUrl: "https://github.example",
  runId: 42,
};

test("main failures open one issue per check and revision", async () => {
  const issues = [];
  const searches = [];
  const github = {
    rest: {
      search: {
        issuesAndPullRequests: async ({ q }) => {
          searches.push(q);
          return { data: { items: issues } };
        },
      },
      issues: { create: async (issue) => issues.push(issue) },
    },
  };

  for (const [check, description, diagnostics] of [
    [
      "full test suite",
      "The scheduled server or web unit suite failed on main",
      "the failing job and test logs",
    ],
    ["typecheck", "The server or contracts typecheck failed on main", "compiler diagnostics"],
  ]) {
    const reportDetails = { check, description, diagnostics };
    await report(github, context, reportDetails);
    await report(github, context, reportDetails);
    const title = `Main ${check} failed at 123456789012`;
    const matches = issues.filter((issue) => issue.title === title);
    assert.equal(matches.length, 1);
    const [issue] = matches;
    assert.equal(issue.owner, "example");
    assert.equal(issue.repo, "hub");
    assert.ok(issue.body.includes(description));
    assert.ok(issue.body.includes(diagnostics));
    assert.ok(issue.body.includes(context.sha));
    assert.match(issue.body, /https:\/\/github\.example\/example\/hub\/actions\/runs\/42/);
    assert.equal(searches.at(-1), `repo:example/hub is:issue in:title "${title}"`);
  }
  assert.equal(issues.length, 2);
});
