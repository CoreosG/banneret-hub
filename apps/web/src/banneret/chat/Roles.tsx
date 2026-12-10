import { countLabel } from "../countLabel";
import * as Schema from "effect/Schema";
import { useState } from "react";
import {
  AuthEnvironmentMaintainScope,
  CHAT_POLICY_FLAG,
  RolesResponse,
  type ChannelAction,
  type PermissionKey,
  type RoleDetail,
} from "@t3tools/contracts";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnrolmentViews } from "../enrolmentStore";
import { effectiveWorkspaceId } from "../workspaces.logic";
import { useSwitchWorkspace } from "../useSwitchWorkspace";
import { openWorkspaceDialog, useWorkspaces } from "../workspacesStore";
import { useScopedWorkspaceChoice } from "../workspaceScope";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useEnterpriseFeed, type EnterpriseFeed } from "../useEnterpriseFeed";
import { chatRpc, useChatRead } from "./client";
import { PermissionControls, permissionValues } from "./PermissionControls";

const decode = Schema.decodeUnknownSync(RolesResponse);
/** The relay contract's `RoleId` rule, said in words under the field. */
const ROLE_ID_RULE =
  "Use lowercase letters, numbers and underscores (_). Start with a letter. 32 characters at most. No hyphens or spaces.";
/** Names the accounts a change reaches; the count covers holders this viewer's team list omits. */
function affected(names: readonly string[], count: number) {
  const others = count - names.length;
  if (!names.length) return countLabel(count, "person", "people");
  const parts = others > 0 ? [...names, countLabel(others, "other")] : names;
  return parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts.at(-1) : parts[0];
}
const blank: RoleDetail = { id: "", name: "", forOutside: false, permissions: {}, memberCount: 0 };
type Operation = Extract<ChannelAction, { kind: "roles" }>["action"];
export function WorkspaceRoles() {
  const enterprise = useEnterpriseFeed();
  const maintain = useEnvironmentScope(
    enterprise?.environmentId ?? null,
    AuthEnvironmentMaintainScope,
  );
  // The company whose role list is open. It outlives a workspace switch, so the switch opens the list.
  const [openFor, setOpenFor] = useState<string | null>(null);
  if (!enterprise) return <RolesElsewhere open={setOpenFor} />;
  if (!enterprise.enrolment.me?.permissions.includes("relay.admin")) return <AdminsOnly />;
  if (!maintain || !enterprise.feed.sections.includes("roles")) return null;
  const { id } = enterprise.workspace;
  return (
    <section className="px-4 py-3">
      {openFor === id ? (
        <RoleList key={id} enterprise={enterprise} close={() => setOpenFor(null)} />
      ) : (
        <Button variant="outline" onClick={() => setOpenFor(id)}>
          Roles
        </Button>
      )}
    </section>
  );
}
function AdminsOnly() {
  return <p className="px-4 py-3 text-sm text-muted-foreground">Company admins manage roles.</p>;
}
/** What the section says while the active workspace has no roles to show. */
function RolesElsewhere({ open }: { open: (workspaceId: string) => void }) {
  const environmentId = usePrimaryEnvironmentId();
  const maintain = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const views = useEnrolmentViews(environmentId);
  const workspaces = useWorkspaces();
  const switchWorkspace = useSwitchWorkspace();
  const companies = workspaces.filter((workspace) => workspace.relay);
  const activeId = effectiveWorkspaceId(useScopedWorkspaceChoice(), workspaces);
  const active = companies.find((workspace) => workspace.id === activeId);
  if (!active && views.some((view) => view.state === "configured")) {
    const joined = companies.flatMap((workspace) => {
      const view = views.find(
        (v) =>
          v.state === "configured" &&
          v.workspaceId === workspace.id &&
          v.relayOrigin === workspace.relay?.origin,
      );
      return view ? [{ workspace, me: view.me }] : [];
    });
    const managed = joined.filter(({ me }) => me?.permissions.includes("relay.admin"));
    if (!managed.length) return joined.length ? <AdminsOnly /> : null;
    if (!maintain) return null;
    return (
      <ul className="grid gap-2 px-4 py-3 text-sm">
        {managed.map(({ workspace }) => (
          <li key={workspace.id} className="flex items-center gap-3">
            <span className="min-w-0 max-w-prose wrap-anywhere">
              Switch to {workspace.name} to manage roles
            </span>
            <Button
              variant="outline"
              aria-label={"Switch to " + workspace.name}
              onClick={() => {
                open(workspace.id);
                switchWorkspace(workspace.id);
              }}
            >
              Switch
            </Button>
          </li>
        ))}
      </ul>
    );
  }
  const company = active ?? (companies.length === 1 ? companies[0] : undefined);
  return (
    <section className="flex items-center gap-3 px-4 py-3 text-sm">
      <span>Join {company?.relay?.displayName ?? "a company"} to manage roles</span>
      <Button
        variant="outline"
        disabled={environmentId === null}
        onClick={() =>
          openWorkspaceDialog({
            kind: "enterprise",
            ...(environmentId && { environmentId }),
            ...(company?.relay && { origin: company.relay.origin }),
          })
        }
      >
        Join
      </Button>
    </section>
  );
}
function RoleList({ enterprise, close }: { enterprise: EnterpriseFeed; close: () => void }) {
  const [rev, refresh] = useState(0);
  const list = useChatRead(
    async () =>
      decode(await chatRpc.run(enterprise.target, { kind: "roles", action: { op: "list" } })),
    rev + ":" + (enterprise.feed.chatRevision ?? 0),
  );
  const roles = list.value?.items;
  const catalog = list.value?.catalog;
  const [selection, select] = useState<string | null>(null),
    [draft, newDraft] = useState<RoleDetail | null>(null);
  const role = draft ?? roles?.find((r) => r.id === selection) ?? roles?.[0];
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function run(action: Operation) {
    setBusy(true);
    setError("");
    try {
      await chatRpc.run(enterprise.target, { kind: "roles", action });
      newDraft(null);
      if (action.op === "save") select(action.id);
      refresh((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }
  return (
    <div className="grid gap-4 text-sm">
      <header className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto text-xl font-semibold tracking-tight">Roles</h2>
        <Button
          disabled={busy || !roles}
          onClick={() => {
            newDraft({ ...blank });
            setError("");
          }}
        >
          New role
        </Button>
        <Button variant="ghost" onClick={close}>
          Close
        </Button>
      </header>
      <div className="grid gap-4 md:grid-cols-[12rem_1fr]">
        <nav aria-label="Roles" className="grid content-start gap-1">
          {roles?.map((r) => (
            <Button
              key={r.id}
              disabled={busy}
              variant={!draft && role?.id === r.id ? "secondary" : "ghost"}
              onClick={() => {
                newDraft(null);
                select(r.id);
                setError("");
              }}
            >
              {r.name} ({r.memberCount})
            </Button>
          ))}
        </nav>
        {role && (
          <RoleEditor
            key={JSON.stringify([role, rev])}
            role={role}
            catalog={catalog}
            creating={!!draft}
            roles={roles ?? []}
            enterprise={enterprise}
            busy={busy}
            run={run}
            duplicate={() => {
              newDraft({ ...role, id: "", name: role.name + " copy", memberCount: 0 });
              setError("");
            }}
          />
        )}
      </div>
      {(list.error || error) && <p role="alert">{error || list.error}</p>}
    </div>
  );
}
function RoleEditor({
  role,
  catalog,
  creating,
  roles,
  enterprise,
  busy,
  run,
  duplicate,
}: {
  role: RoleDetail;
  catalog: readonly PermissionKey[] | undefined;
  creating: boolean;
  roles: readonly RoleDetail[];
  enterprise: EnterpriseFeed;
  busy: boolean;
  run: (action: Operation) => Promise<void>;
  duplicate: () => void;
}) {
  const [name, setName] = useState(role.name),
    [id, setId] = useState(role.id),
    [outside, setOutside] = useState(role.forOutside);
  const [permissions, setPermissions] = useState(role.permissions);
  // Board lists as typed; a key not typed in keeps its stored value.
  const [boardText, setBoardText] = useState<Readonly<Record<string, string>>>({});
  const [person, setPerson] = useState("");
  const people = enterprise.feed.team?.value?.people ?? [];
  function set(key: string, value: true | string | undefined) {
    setPermissions((current) => {
      const next = { ...current };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
  }
  return (
    <fieldset disabled={busy} className="grid content-start gap-4 rounded-lg border p-4">
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run({
            op: "save",
            id,
            role: {
              name: name.trim(),
              forOutside: outside,
              permissions: permissionValues(permissions, boardText),
            },
          });
        }}
      >
        {creating && (
          <div className="grid gap-1">
            <label>
              Role ID
              <Input
                required
                pattern="[a-z][a-z0-9_]{0,31}"
                title={ROLE_ID_RULE}
                aria-describedby="role-id-rule"
                value={id}
                onChange={(e) => setId(e.target.value)}
              />
            </label>
            <p id="role-id-rule" className="text-xs text-muted-foreground">
              {ROLE_ID_RULE}
            </p>
          </div>
        )}
        <label>
          Role name
          <Input required value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          <input
            type="checkbox"
            checked={outside}
            onChange={(e) => {
              setOutside(e.target.checked);
              if (!e.target.checked) return;
              const refused = new Set(
                catalog?.filter((key) => !key.outsideAllowed).map((key) => key.id),
              );
              const allowed = <T,>(record: Readonly<Record<string, T>>) =>
                Object.fromEntries(Object.entries(record).filter(([key]) => !refused.has(key)));
              setPermissions(allowed(permissions));
              setBoardText(allowed(boardText));
            }}
          />{" "}
          For outside collaborators
        </label>
        {catalog ? (
          <PermissionControls
            catalog={catalog}
            outside={outside}
            permissions={permissions}
            boardText={boardText}
            set={set}
            setBoards={(key, text) => setBoardText((current) => ({ ...current, [key]: text }))}
          />
        ) : (
          <p>This relay doesn't list its permissions; update the relay.</p>
        )}
        {role.memberCount > 0 && (
          <p>
            Changes apply to{" "}
            {affected(
              people.filter((p) => p.role.id === role.id).map((p) => p.login),
              role.memberCount,
            )}
            . Channel memberships stay as they are.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            disabled={!name.trim() || (creating && roles.some((r) => r.id === id))}
          >
            Save role
          </Button>
          {!creating && (
            <>
              <Button type="button" variant="outline" onClick={duplicate}>
                Duplicate
              </Button>
              {role.template && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void run({ op: "reset", id })}
                >
                  Reset to template
                </Button>
              )}
              {(!role.template || enterprise.feed.chatFlags?.includes(CHAT_POLICY_FLAG)) && (
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => void run({ op: "delete", id })}
                >
                  Delete role
                </Button>
              )}
            </>
          )}
        </div>
      </form>
      {!creating && (
        <form
          className="flex flex-wrap items-end gap-2 border-t pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            void run({ op: "assign", roleId: id, person });
          }}
        >
          <label>
            Assign to person
            <Input
              required
              list="role-people"
              placeholder="Person ID"
              value={person}
              onChange={(e) => setPerson(e.target.value)}
            />
          </label>
          <datalist id="role-people">
            {people
              .filter((p) => p.admission !== "outside" || outside)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.login}
                </option>
              ))}
          </datalist>
          <Button
            type="submit"
            disabled={
              !person ||
              people.some((p) => p.id === person && p.admission === "outside" && !role.forOutside)
            }
          >
            Assign role
          </Button>
        </form>
      )}
    </fieldset>
  );
}
