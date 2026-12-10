import {
  type BanneretRoleSafeguards,
  NamedRolePermissions,
  type PermissionKey,
} from "@t3tools/contracts";

export interface RoleWrite {
  name: string;
  forOutside: boolean;
  permissions: Record<string, true | string | string[]>;
  safeguards?: BanneretRoleSafeguards;
}

/** A role's safeguards as its members read them: fully filled in. */
export const memberSafeguards = ({ safeguards }: RoleWrite) => ({
  approvals: {
    expiryMinutes: safeguards?.approvals?.expiryMinutes ?? 10,
    tools: safeguards?.approvals?.tools ?? {},
  },
  deviceConfirmation: safeguards?.deviceConfirmation ?? false,
  crossWorkspaceGrants: safeguards?.crossWorkspaceGrants ?? false,
});
const enabled = (keys: string) =>
  Object.fromEntries(keys.split(" ").map((key) => [key, true as const]));
export const namedPermissions = Object.keys(NamedRolePermissions.fields);
const contractor = {
  ...enabled("dm.group agents.mention agents.ask agents.dm agents.wakeOthers hub.team"),
  "dm.start": "anyone",
  "scope.people": "all",
  "scope.boards": "all",
};
const staff = {
  ...contractor,
  "usage.seeShared": true as const,
  "staff.tools": true as const,
  ...enabled(
    "channels.seePublic channels.createPublic channels.createPrivate channels.invite dm.outsiders hub.health hub.pool",
  ),
};
export const templates: Record<string, RoleWrite> = {
  founder: {
    name: "Founder",
    forOutside: false,
    permissions: {
      ...staff,
      ...enabled(namedPermissions.filter((key) => !key.startsWith("persona.")).join(" ")),
      ...enabled(
        "channels.manageAll channels.openToOutside channels.directoryAll hub.machinesAll relay.admin",
      ),
    },
  },
  staff: { name: "Staff", forOutside: false, permissions: staff },
  contractor: { name: "Contractor", forOutside: false, permissions: contractor },
  outside: {
    name: "Outside collaborator",
    forOutside: true,
    permissions: {
      "agents.mention": true,
      "dm.start": "shared_channel",
      "scope.people": "shared_channels",
      "scope.boards": "all",
    },
  },
};

/** The one role of a relay whose template pack is off: every key in the catalog, at its widest. */
export function everyPermissionRole(catalog: ReadonlyArray<PermissionKey>): RoleWrite {
  return {
    name: "Admin",
    forOutside: false,
    permissions: Object.fromEntries(
      catalog.map(({ id, type, values }) => [
        id,
        type === "flag" ? true : type === "boards" ? "all" : values![0]!.value,
      ]),
    ),
  };
}

export function chatPolicyTemplates(): Record<string, RoleWrite> {
  const withoutOutsideDm = ({ permissions, ...role }: RoleWrite) => {
    const { "dm.outsiders": _outsideDm, ...rest } = permissions;
    return { ...role, permissions: rest };
  };
  return {
    ...templates,
    founder: withoutOutsideDm(templates.founder!),
    staff: withoutOutsideDm(templates.staff!),
    member: {
      name: "Member",
      forOutside: false,
      permissions: {
        "channels.seePublic": true,
        "dm.start": "shared_channel",
        "scope.people": "shared_channels",
        "scope.boards": "all",
      },
    },
  };
}
