# UI-04: Workspace tabs mean Banneret workspaces

**Status:** Approved decision · 2026-12-01

## Context

Settings → Appearance → "Tabs show" offers Chats or Workspaces. Release 0.1.1305 shipped Workspaces as one tab per
project. In the Hub, "workspace" is the switcher's choice: Personal or a company (see the glossary).

## Decision

- In Workspaces mode, each tab is one Banneret workspace: Personal and each joined company.
- Choosing a tab is the same as choosing that workspace in the switcher.
- Chats stays the default and is unchanged.
- The per-project mode is removed, not kept as a third choice.

## Boundaries

- Requirements and acceptance are in [PRD-UI-workspace-tabs](../prd/PRD-UI-workspace-tabs.md).
- Grouping chats by project stays T3's sidebar feature.

## Rejected options and why

- **Keep per-project tabs as a third mode:** a second meaning of "workspace" in the same app; more to maintain.
- **Workspaces as the default:** Chats is the familiar T3 behaviour and stays the default.

## Sources

[apps/web/src/banneret/tabs/workspaceTabs.logic.ts:1-3] [apps/web/src/banneret/tabs/TabsShowSetting.tsx:25]
