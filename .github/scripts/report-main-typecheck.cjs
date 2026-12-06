module.exports = async function reportMainTypecheck(github, context) {
  const { owner, repo } = context.repo;
  const title = `Main typecheck failed at ${context.sha.slice(0, 12)}`;
  const existing = await github.rest.search.issuesAndPullRequests({
    q: `repo:${owner}/${repo} is:issue in:title "${title}"`,
  });
  if (existing.data.items.some((issue) => issue.title === title)) return;

  const run = `${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`;
  await github.rest.issues.create({
    owner,
    repo,
    title,
    body:
      `The server or contracts typecheck failed on main at \`${context.sha}\`.\n\n` +
      `[Open the CI run](${run}) for compiler diagnostics.`,
  });
};
