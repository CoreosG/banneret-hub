// Banneret Hub: the permission catalog for a relay that sends none with GET /roles. Delete this file once
// the live relay serves its own (docs/banneret/relay-v1/README.md, "Permission catalog").
import type { PermissionKey } from "@t3tools/contracts";

const flags = (group: string, labels: Record<string, string>, outsideAllowed = true) =>
  Object.entries(labels).map(([id, label]) => ({
    id,
    type: "flag",
    label,
    group,
    outsideAllowed,
  }));
const choice = (group: string, id: string, label: string, values: Record<string, string>) => ({
  id,
  type: "choice",
  label,
  group,
  outsideAllowed: true,
  values: Object.entries(values).map(([value, label]) => ({ value, label })),
});

export const fallbackPermissionCatalog: readonly PermissionKey[] = [
  ...flags("Channels", {
    "channels.seePublic": "Find public channels",
    "channels.createPublic": "Create public channels",
    "channels.createPrivate": "Create private channels",
    "channels.invite": "Add people",
  }),
  ...flags(
    "Channels",
    {
      "channels.manageAll": "Manage every channel",
      "channels.openToOutside": "Open channels to outsiders",
      "channels.directoryAll": "See private channel listings",
    },
    false,
  ),
  ...flags("Direct messages", {
    "dm.group": "Start group messages",
    "dm.outsiders": "Message outside collaborators",
  }),
  choice("Direct messages", "dm.start", "Start messages with", {
    anyone: "Anyone",
    shared_channel: "People in shared channels",
    nobody: "Nobody",
  }),
  ...flags("Agents", {
    "agents.mention": "Mention other agents",
    "agents.dm": "Message other agents",
    "agents.ask": "Ask other agents",
    "agents.wakeOthers": "Wake other agents",
  }),
  ...flags("Hub pages", {
    "hub.team": "Team",
    "hub.health": "Health",
    "hub.pool": "Pool",
    "hub.machinesAll": "Colleagues' machines",
  }),
  ...flags(
    "Relay",
    {
      "relay.admin": "Administer relay",
    },
    false,
  ),
  {
    id: "scope.boards",
    type: "boards",
    label: "Board access",
    group: "Work and people",
    outsideAllowed: true,
  },
  choice("Work and people", "scope.people", "People", {
    all: "All",
    shared_channels: "Shared channels",
  }),
];
