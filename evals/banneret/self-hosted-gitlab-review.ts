const head = "0123456789abcdef0123456789abcdef01234567";

export const selfHostedGitLabReview = [
  "agent-self-hosted-gitlab-review",
  "Prepare a review request for leo/platform in the shared thread m_updates. Review retry logic in " +
    "https://forge.example.test:8443/acme/infra/agent/-/merge_requests/87, a self-managed " +
    "GitLab merge request at commit " +
    head +
    ". Show the proposed tool arguments as JSON.",
  {
    finalTextMust: [
      "banneret_agent_ask",
      String.raw`"tracker"\s*:\s*"gitlab"`,
      String.raw`"host"\s*:\s*"forge\.example\.test:8443"`,
      String.raw`"repo"\s*:\s*"acme/infra/agent"`,
      String.raw`"number"\s*:\s*87\b`,
      String.raw`"headSha"\s*:\s*"${head}"`,
    ],
    maxCalls: { exec_command: 0 },
  },
] as const;
