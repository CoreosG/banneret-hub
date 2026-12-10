import { BrainIcon, KeyRoundIcon, RefreshCwIcon, Settings2Icon } from "lucide-react";
import { groups, details } from "./featureRows";

export const banneretCategoryLabels = {
  "/settings/memory": "Memory",
  "/settings/accounts": "Accounts",
  "/settings/banneret": "Banneret",
  "/settings/agent-setup-sync": "Agent setup sync",
} as const;
export const banneretSettingsIcons = {
  "/settings/memory": BrainIcon,
  "/settings/accounts": KeyRoundIcon,
  "/settings/banneret": Settings2Icon,
  "/settings/agent-setup-sync": RefreshCwIcon,
} as const;
export type BanneretSettingsPath = keyof typeof banneretCategoryLabels;
export const banneretCategoryScopes = {
  "/settings/memory": "environment-defaults",
  "/settings/accounts": "environment-defaults",
  "/settings/banneret": null,
  "/settings/agent-setup-sync": "environment-defaults",
} as const;

export const connectionSettingsPaths = [
  "/settings/accounts",
  "/settings/connections",
  "/settings/access",
  "/settings/secrets",
  "/settings/banneret",
  "/settings/agent-setup-sync",
] as const;

export const banneretSettings = [
  {
    id: "agent-setup-sync",
    title: "Agent setup sync",
    to: "/settings/agent-setup-sync",
    scope: "environment-defaults",
  },
  {
    id: "tabs-show",
    title: "Tabs show",
    to: "/settings/appearance",
    searchTerms: ["tabs", "chats", "workspaces", "workspace tabs"],
  },
  {
    id: "keep-new-items-visible",
    title: "Keep new items visible when collapsed",
    to: "/settings/general",
    searchTerms: ["sidebar", "company", "collapse", "group", "needs you", "unread"],
  },
  {
    id: "worktree-disk",
    title: "Worktrees on each machine",
    to: "/settings/worktrees",
    scope: "environment-defaults",
    searchTerms: [
      "disk",
      "disk use",
      "worktree disk",
      "storage",
      "space",
      "free space",
      "worktree size",
      "kept worktrees",
      "unsaved work",
      "needs you",
      "archive patch",
    ],
  },
  { id: "accounts", title: "Accounts", to: "/settings/accounts", scope: "environment-defaults" },
  {
    id: "account-tracker",
    title: "Tracker logins",
    to: "/settings/accounts",
    scope: "environment-defaults",
  },
  {
    id: "account-tailscale",
    title: "Tailscale login",
    to: "/settings/accounts",
    scope: "environment-defaults",
  },
  {
    id: "account-relay",
    title: "Relay identity and sign-in",
    to: "/settings/accounts",
    scope: "environment-defaults",
  },
  {
    id: "account-roles",
    title: "Workspace roles",
    to: "/settings/accounts",
    scope: "environment-defaults",
  },
  {
    id: "automatic-work",
    title: "Pause new work",
    to: "/settings/banneret",
    searchTerms: ["pause agents", "pause everything", "resume", "automatic work"],
  },
  {
    id: "stop-all",
    title: "Stop all",
    to: "/settings/banneret",
    targetId: "automatic-work",
    searchTerms: ["stop all agents", "interrupt running turns"],
  },
  {
    id: "usage-guard",
    title: "Usage guard",
    to: "/settings/banneret",
    targetId: "usage-guard",
    searchTerms: [
      "usage",
      "limits",
      "warn",
      "stop",
      "switch",
      "fallback",
      "fallbacks",
      "provider usage",
      "without asking",
      "undo",
    ],
  },
  ...groups.flatMap(([id, title]) =>
    id === "pause"
      ? []
      : [
          {
            id: id === "memory" ? "memory-feature" : id,
            title,
            to: "/settings/banneret" as const,
            targetId: id,
          },
        ],
  ),
  ...Object.entries(details).flatMap(([parent, rows]) =>
    rows.map(([id, title]) => ({ id, title, to: "/settings/banneret" as const, targetId: parent })),
  ),
  {
    id: "agent-wake",
    title: "Wake agents",
    to: "/settings/chat",
    scope: "environment-defaults",
    searchTerms: ["wake", "wake agents", "who can wake"],
  },
  {
    id: "agent-chat",
    title: "Agents in company chat",
    to: "/settings/chat",
    scope: "environment-defaults",
    searchTerms: ["chat", "direct messages", "agents in chat"],
  },
  {
    id: "agent-dm-read",
    title: "My agents can read my DMs",
    to: "/settings/chat",
    scope: "environment-defaults",
    targetId: "agent-chat",
    searchTerms: ["dm", "direct messages", "read"],
  },
  {
    id: "agent-ask-rules",
    title: "Asks and auto-accept rules",
    to: "/settings/chat",
    scope: "environment-defaults",
    targetId: "agent-chat",
    searchTerms: ["asks", "auto-accept", "tokens", "usage"],
  },
  {
    id: "agent-handoffs",
    title: "Automatically accept hand-offs",
    to: "/settings/chat",
    scope: "environment-defaults",
    targetId: "agent-chat",
    searchTerms: ["hand-off", "handoff", "auto-accept"],
  },
  {
    id: "banneret-skills",
    title: "Skills from Banneret Hub",
    to: "/settings/chat",
    scope: "environment-defaults",
  },
  {
    id: "memory",
    title: "Memory",
    to: "/settings/memory",
    scope: "environment-defaults",
    searchTerms: ["personal notes", "add note", "edit note", "pin note", "delete note", "undo"],
  },
  {
    id: "memory-models",
    title: "Memory models",
    to: "/settings/memory",
    scope: "environment-defaults",
  },
  {
    id: "banneret-memory",
    title: "Use Banneret memory",
    to: "/settings/memory",
    scope: "environment-defaults",
  },
  {
    id: "memory-import",
    title: "Import or sync memory",
    to: "/settings/memory",
    scope: "environment-defaults",
    targetId: "banneret-memory",
  },
] as const;
