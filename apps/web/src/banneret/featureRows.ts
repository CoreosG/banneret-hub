import type { BanneretFeature } from "@t3tools/contracts";

export const groups = [
  ["orchestrators", "Orchestrators", "Designate agents to coordinate work in this workspace."],
  ["memory", "Memory", "Keep notes and corrections for your agents."],
  [
    "agentSetupSync",
    "Agent setup sync",
    "Share selected agent settings between providers on this machine.",
  ],
  ["tasksAndLeases", "Tasks and leases", "Link, claim, and release work from your work tracker."],
  ["asks", "Asks", "Let agents send questions through workspace chat."],
  ["leaseTakeover", "Task takeovers", "Request to take over quiet task claims."],
  ["pause", "Pause", "Show controls to pause automatic work or stop running turns."],
  ["teamOffice", "Team office", "Open the team view and office."],
  ["today", "Today", "See what is happening in the workspace today."],
  ["pinnedChats", "Pinned chats", "Keep selected workspace chats in the sidebar."],
  [
    "providerIntegrations",
    "Provider integrations",
    "Connect to work trackers and other workspace services.",
  ],
  ["more", "More", "Control other workspace features."],
] as const;

export const details = {
  memory: [
    ["skills", "Skills", "Give agents the workspace's Banneret skills."],
    ["knowledgeSearch", "Knowledge search", "Search this workspace's knowledge sources."],
  ],
  tasksAndLeases: [
    ["boards", "Boards", "Browse the workspace's work on its boards."],
    ["maps", "Maps", "See how stages of work fit together."],
    ["handoffs", "Hand-offs", "Let agents pass work to one another."],
  ],
  asks: [
    ["reviewRequests", "Review requests", "Let agents request a review through workspace chat."],
  ],
  teamOffice: [
    ["sharedMachines", "Shared machines", "Use machines your workspace makes available."],
    ["usageDisplay", "Usage display", "See usage information shared in your workspace."],
  ],
  today: [
    ["needsYou", "Needs you", "See work that needs your attention."],
    ["feed", "Feed", "Browse recent workspace events."],
    ["health", "Health", "See health notices from sources your workspace enables."],
  ],
  providerIntegrations: [
    ["plugins", "Plugins", "Use extra services that provide Banneret features."],
  ],
  more: [
    ["teamChat", "Team chat", "Read and send messages in workspace chats."],
    ["workspaceTabs", "Workspace tabs", "Offer a tab for each workspace."],
    [
      "threadTransfer",
      "Move and copy threads",
      "Move or copy a thread between supported projects.",
    ],
    [
      "worktreeHousekeeping",
      "Worktree housekeeping",
      "Check worktree disk use and offer Hub cleanup options.",
    ],
    ["companySearch", "Company search", "Find people and work in your workspace."],
    ["portsPanel", "Ports panel", "Find ports listening on a connected machine."],
    [
      "workspaceFileTransfer",
      "Workspace file transfer",
      "Upload and download files in a connected workspace.",
    ],
  ],
} satisfies Partial<Record<BanneretFeature, ReadonlyArray<FeatureRow>>>;

export type FeatureRow = readonly [BanneretFeature, string, string];
export const labels = new Map<BanneretFeature, string>(
  [...groups, ...Object.values(details).flat()].map(([key, title]) => [key, title]),
);

export function featureSection(feature: BanneretFeature) {
  return (
    Object.entries(details).find(([, rows]) => rows.some(([key]) => key === feature))?.[0] ??
    feature
  );
}
