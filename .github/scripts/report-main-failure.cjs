module.exports = async function reportMainFailure(
  github,
  context,
  { check, description, diagnostics },
) {
  const { owner, repo } = context.repo;
  const title = `Main ${check} failed at ${context.sha.slice(0, 12)}`;
  const existing = await github.rest.search.issuesAndPullRequests({
    q: `repo:${owner}/${repo} is:issue in:title "${title}"`,
  });
  if (existing.data.items.some((issue) => issue.title === title)) return;

  const run = `${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`;
  await github.rest.issues.create({
    owner,
    repo,
    title,
    body: `${description} at \`${context.sha}\`.\n\n[Open the CI run](${run}) for ${diagnostics}.`,
  });
};
