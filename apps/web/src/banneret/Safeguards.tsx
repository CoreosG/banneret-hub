// Banneret Hub: Settings → Accounts → Safeguards, where a company admin sets the extra checks per
// role (docs/hub/map/roles-and-permissions.md#safeguards). Every change saves at once, and the screen
// shows only what the relay holds.
import {
  AuthEnvironmentMaintainScope,
  RolesResponse,
  maxSafeguardTools,
  BanneretSafeguardExpiryMinutes,
  type BanneretSafeguards,
  type RoleDetail,
  type BanneretSafeguardToolValue,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { XIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { cn } from "../lib/utils";
import { useEnvironmentScope } from "../state/session";
import { chatRpc, useChatRead } from "./chat/client";
import { countLabel } from "./countLabel";
import type { RelayTarget } from "./enrolmentStore";
import { useKnownMcpServers } from "./safeguardServers";
import {
  askFirstKeys,
  describeToolKey,
  readRoleSafeguards,
  SAFEGUARD_BUILTIN_TOOLS,
  safeguardsSummary,
  safeguardsToSave,
  sameSafeguards,
  typedToolKey,
  type McpServerChoice,
} from "./safeguards.logic";
import { useEnterpriseFeed, type EnterpriseFeed } from "./useEnterpriseFeed";

const decodeRoles = Schema.decodeUnknownSync(RolesResponse);
const readRoles = async (target: RelayTarget) =>
  decodeRoles(await chatRpc.run(target, { kind: "roles", action: { op: "list" } })).items;

type Edit = (current: BanneretSafeguards) => BanneretSafeguards;

const NOT_KEPT = "This relay doesn't support safeguards yet. Ask whoever runs it to update it.";

/**
 * Writes one change on top of what the relay holds now, so a role edited elsewhere keeps that edit,
 * and returns the roles as read back.
 */
async function saveSafeguards(target: RelayTarget, roleId: string, edit: Edit) {
  const role = (await readRoles(target)).find((entry) => entry.id === roleId);
  const current = role && readRoleSafeguards(role.safeguards);
  if (!role || !current) throw new Error("This role changed. Open this page again.");
  const next = edit(current);
  const { name, forOutside, permissions } = role;
  await chatRpc
    .run(target, {
      kind: "roles",
      action: {
        op: "save",
        id: roleId,
        role: { name, forOutside, permissions, safeguards: safeguardsToSave(next) },
      },
    })
    .catch((error: Error & { code?: string }) => {
      // A relay from before safeguards refuses the field it does not know.
      throw error.code === "malformed" || error.code === "invalid_request"
        ? new Error(NOT_KEPT)
        : error;
    });
  const roles = await readRoles(target);
  const kept = readRoleSafeguards(roles.find((entry) => entry.id === roleId)?.safeguards);
  if (!kept || !sameSafeguards(kept, next)) throw new Error(NOT_KEPT);
  return roles;
}

/** Renders only for an admin looking at a company workspace. */
export function WorkspaceSafeguards() {
  const enterprise = useEnterpriseFeed();
  const maintain = useEnvironmentScope(
    enterprise?.environmentId ?? null,
    AuthEnvironmentMaintainScope,
  );
  if (
    !enterprise ||
    enterprise.workspace.kind !== "enterprise" ||
    !enterprise.enrolment.me?.permissions.includes("relay.admin") ||
    !enterprise.feed.sections.includes("roles") ||
    !maintain
  )
    return null;
  return <Safeguards key={enterprise.workspace.id} enterprise={enterprise} />;
}

function Safeguards({ enterprise }: { enterprise: EnterpriseFeed }) {
  const headingId = useId();
  const [rev, refresh] = useState(0);
  const list = useChatRead(
    () => readRoles(enterprise.target),
    rev + ":" + (enterprise.feed.chatRevision ?? 0),
  );
  // The read-back of the last save, shown until the next read arrives.
  const [written, setWritten] = useState<{
    over: typeof list.value;
    roles: readonly RoleDetail[];
  }>();
  const roles = written && written.over === list.value ? written.roles : list.value;
  const [selection, select] = useState<string | null>(null);
  const role = roles?.find((entry) => entry.id === selection) ?? roles?.[0];
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const servers = useKnownMcpServers(enterprise.environmentId, enterprise.target.relayOrigin);

  function open(id: string) {
    select(id);
    setSaved("");
    setError("");
  }
  async function save(roleId: string, edit: Edit, done: string) {
    setBusy(true);
    setSaved("");
    setError("");
    await saveSafeguards(enterprise.target, roleId, edit).then(
      (next) => {
        setWritten({ over: list.value, roles: next });
        setSaved(done + " Members' Hubs pick this up on their next refresh.");
      },
      (failure: Error) => setError("Couldn't save, so nothing changed. " + failure.message),
    );
    refresh((n) => n + 1);
    setBusy(false);
  }

  return (
    <section aria-labelledby={headingId} className="grid gap-3 border-y px-4 py-4 text-sm">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={headingId} className="text-xl font-semibold tracking-tight">
          Safeguards
        </h2>
        <span className="text-xs text-muted-foreground">Only workspace admins see this.</span>
      </header>
      <p className="max-w-prose text-muted-foreground">
        Extra checks for this company workspace, set per role. Everything runs as usual until you
        change it. Personal and Solo workspaces are never affected.
      </p>
      {!roles ? (
        !list.error && <p className="text-muted-foreground">Loading roles…</p>
      ) : (
        <div className="grid items-start gap-4 md:grid-cols-[12rem_minmax(0,1fr)]">
          <nav aria-label="Safeguards by role" className="hidden gap-0.5 md:grid">
            {roles.map((entry) => {
              const safeguards = readRoleSafeguards(entry.safeguards);
              const summary = safeguards ? safeguardsSummary(safeguards) : "Can't be read";
              return (
                <button
                  key={entry.id}
                  type="button"
                  disabled={busy}
                  aria-current={entry.id === role?.id}
                  className="grid cursor-pointer gap-px rounded-md px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=true]:bg-accent hover:bg-accent"
                  onClick={() => open(entry.id)}
                >
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate font-medium">{entry.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {countLabel(entry.memberCount, "member")}
                    </span>
                  </span>
                  <span className={cn("text-xs", !summary && "text-muted-foreground")}>
                    {summary || "Nothing on"}
                  </span>
                </button>
              );
            })}
          </nav>
          <label className="flex items-center gap-2 md:hidden">
            Role
            <select
              className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1"
              disabled={busy}
              value={role?.id ?? ""}
              onChange={(event) => open(event.target.value)}
            >
              {roles.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
          {role && (
            <RolePane
              key={role.id}
              role={role}
              servers={servers}
              busy={busy}
              save={(edit, done) => void save(role.id, edit, done)}
            />
          )}
        </div>
      )}
      <p aria-live="polite" className="text-xs text-muted-foreground empty:hidden">
        {saved}
      </p>
      {(error || list.error) && (
        <p role="alert" className="text-destructive">
          {error || list.error}
        </p>
      )}
    </section>
  );
}

function RolePane({
  role,
  servers,
  busy,
  save,
}: {
  role: RoleDetail;
  servers: ReadonlyArray<McpServerChoice>;
  busy: boolean;
  save: (edit: Edit, done: string) => void;
}) {
  const safeguards = readRoleSafeguards(role.safeguards);
  const members = countLabel(role.memberCount, "member");
  return (
    <div className="min-w-0 rounded-lg border">
      <div className="flex flex-wrap items-baseline gap-x-2.5 border-b px-3 py-3">
        <h3 className="text-base font-semibold">{role.name}</h3>
        <span className="text-xs text-muted-foreground">{members}</span>
      </div>
      {safeguards ? (
        <>
          <Approvals safeguards={safeguards} servers={servers} busy={busy} save={save} />
          <Toggle
            title="Device confirmation"
            description="A new phone, browser or linked machine is confirmed once, with a six-digit code, before it can approve cards or change sensitive settings for this workspace. It can still read threads. Personal and Solo use never asks."
            checked={safeguards.deviceConfirmation}
            disabled={busy}
            onChange={(on) =>
              save(
                (current) => ({ ...current, deviceConfirmation: on }),
                `Device confirmation turned ${on ? "on" : "off"} for ${role.name}.`,
              )
            }
          />
          <Toggle
            title="Reach across workspaces"
            description="An agent in this workspace needs its person's OK before it reads or acts on threads in another workspace on the same machine."
            checked={safeguards.crossWorkspaceGrants}
            disabled={busy}
            onChange={(on) =>
              save(
                (current) => ({ ...current, crossWorkspaceGrants: on }),
                `Reach across workspaces turned ${on ? "on" : "off"} for ${role.name}.`,
              )
            }
          />
          <MembersSee role={role.name} safeguards={safeguards} servers={servers} />
        </>
      ) : (
        <p className="px-3 py-3 text-muted-foreground">
          This role's safeguards were saved by a newer version. Update this app to change them.
        </p>
      )}
    </div>
  );
}

const RULES: ReadonlyArray<readonly [BanneretSafeguardToolValue, string]> = [
  ["auto", "Runs on its own"],
  ["ask", "Asks first"],
];
const TYPED = "typed";

function Approvals({
  safeguards,
  servers,
  busy,
  save,
}: {
  safeguards: BanneretSafeguards;
  servers: ReadonlyArray<McpServerChoice>;
  busy: boolean;
  save: (edit: Edit, done: string) => void;
}) {
  const { tools, expiryMinutes } = safeguards.approvals;
  const keys = Object.keys(tools).toSorted();
  const [typing, setTyping] = useState(false);
  const setTools = (
    change: (tools: Record<string, BanneretSafeguardToolValue>) => void,
    done: string,
  ) =>
    save((current) => {
      const next = { ...current.approvals.tools };
      change(next);
      return { ...current, approvals: { ...current.approvals, tools: next } };
    }, done);
  const setRule = (key: string, rule: BanneretSafeguardToolValue) =>
    setTools(
      (next) => {
        next[key] = rule;
      },
      `${describeToolKey(key, servers).name} now ${rule === "ask" ? "asks first" : "runs on its own"}.`,
    );
  const offered = [
    ...Object.keys(SAFEGUARD_BUILTIN_TOOLS),
    ...servers.map((server) => "mcp:" + server.name),
  ].filter((key) => !(key in tools));
  return (
    <>
      <fieldset disabled={busy} className="grid min-w-0 gap-2.5 px-3 py-3">
        <div>
          <div className="font-medium">Approvals</div>
          <p className="text-xs text-muted-foreground">
            Tools and MCP servers listed as Asks first wait for their person to approve each call.
            Anything not listed runs on its own, including tools added later.
          </p>
        </div>
        {keys.length ? (
          <ul aria-label="Listed tools" className="divide-y rounded-md border">
            {keys.map((key) => {
              const { name, kind, unenforced } = describeToolKey(key, servers);
              return (
                <li key={key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-1.5">
                  <span className={cn("min-w-0 flex-1 wrap-anywhere", key.includes("/") && "pl-4")}>
                    {name}
                    <span className="block text-xs text-muted-foreground">{kind}</span>
                    {unenforced && (
                      <span className="block text-xs text-warning-foreground">
                        Can&apos;t be enforced: on this machine its calls don&apos;t go through the
                        Hub.
                      </span>
                    )}
                  </span>
                  <select
                    aria-label={name}
                    className="rounded-md border bg-background px-2 py-1"
                    value={tools[key]}
                    onChange={(event) =>
                      setRule(key, event.target.value as BanneretSafeguardToolValue)
                    }
                  >
                    {RULES.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={"Remove " + name}
                    onClick={() =>
                      setTools((next) => {
                        delete next[key];
                      }, `${name} removed from the list.`)
                    }
                  >
                    <XIcon aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-muted-foreground">
            Every tool runs on its own. Add one to make it ask first.
          </p>
        )}
        {keys.length >= maxSafeguardTools ? (
          <p className="text-xs text-muted-foreground">
            The list is full ({maxSafeguardTools} entries).
          </p>
        ) : typing ? (
          <TypedTool
            listed={tools}
            cancel={() => setTyping(false)}
            add={(key) => {
              setTyping(false);
              setRule(key, "ask");
            }}
          />
        ) : (
          <select
            aria-label="Add a tool or MCP server"
            className="w-full max-w-80 rounded-md border bg-background px-2 py-1"
            value=""
            onChange={(event) => {
              if (event.target.value === TYPED) setTyping(true);
              else if (event.target.value) setRule(event.target.value, "ask");
            }}
          >
            <option value="">Add a tool or MCP server…</option>
            {offered.map((key) => {
              const { name, kind, unenforced } = describeToolKey(key, servers);
              return (
                <option key={key} value={key}>
                  {`${name} (${kind})${unenforced ? " · Can't be enforced" : ""}`}
                </option>
              );
            })}
            <option value={TYPED}>Another MCP server or tool, by name…</option>
          </select>
        )}
      </fieldset>
      {askFirstKeys(safeguards).length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t px-3 py-2.5">
          <label className="flex flex-wrap items-center gap-2">
            Unanswered cards expire after
            <select
              disabled={busy}
              className="rounded-md border bg-background px-2 py-1"
              value={expiryMinutes}
              onChange={(event) => {
                const minutes = Number(event.target.value) as BanneretSafeguardExpiryMinutes;
                save(
                  (current) => ({
                    ...current,
                    approvals: { ...current.approvals, expiryMinutes: minutes },
                  }),
                  `Cards now expire after ${minutes} minutes.`,
                );
              }}
            >
              {BanneretSafeguardExpiryMinutes.literals.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {minutes} minutes
                </option>
              ))}
            </select>
          </label>
          <span className="text-xs text-muted-foreground">
            The agent is told no and carries on. Work never waits longer.
          </span>
        </div>
      )}
    </>
  );
}

function TypedTool({
  listed,
  add,
  cancel,
}: {
  listed: Readonly<Record<string, BanneretSafeguardToolValue>>;
  add: (key: string) => void;
  cancel: () => void;
}) {
  const hintId = useId();
  const [text, setText] = useState("");
  const key = typedToolKey(text);
  const taken = key !== null && key in listed;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (key !== null && !taken) add(key);
  }
  return (
    <form onSubmit={submit} className="grid gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full max-w-64">
          <Input
            autoFocus
            aria-label="MCP server name, or server/tool"
            aria-describedby={hintId}
            placeholder="tracker or tracker/create_issue"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <Button type="submit" variant="outline" disabled={key === null || taken}>
          Add
        </Button>
        <Button type="button" variant="ghost" onClick={cancel}>
          Cancel
        </Button>
      </div>
      <p id={hintId} className="text-xs text-muted-foreground">
        {taken
          ? "That is already in the list."
          : "An MCP server name in lowercase, or server/tool for one of its tools."}
      </p>
    </form>
  );
}

function Toggle({
  title,
  description,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const descriptionId = useId();
  return (
    <div className="flex items-center justify-between gap-4 border-t px-3 py-3">
      <div>
        <div className="font-medium">{title}</div>
        <p id={descriptionId} className="text-xs text-muted-foreground">
          {description}
        </p>
      </div>
      <Switch
        aria-label={title}
        aria-describedby={descriptionId}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </div>
  );
}

/** What the change means for the people in the role, in their words. */
function MembersSee({
  role,
  safeguards,
  servers,
}: {
  role: string;
  safeguards: BanneretSafeguards;
  servers: ReadonlyArray<McpServerChoice>;
}) {
  const asks = askFirstKeys(safeguards)
    .toSorted()
    .map((key) => describeToolKey(key, servers).name);
  const items = [
    ...(asks.length
      ? [
          `A Review card in the composer and in Needs you when their agent calls ${asks.join(", ")}. Cards expire after ${safeguards.approvals.expiryMinutes} minutes. Everything else runs on its own.`,
        ]
      : []),
    ...(safeguards.deviceConfirmation
      ? [
          "A six-digit code, once per new phone, browser or linked machine, before it can approve cards or change sensitive settings. Personal use needs no code.",
        ]
      : []),
    ...(safeguards.crossWorkspaceGrants
      ? [
          "A Confirm request in Settings → Environments when an agent asks to reach another workspace.",
        ]
      : []),
  ];
  return (
    <div className="rounded-b-lg border-t bg-muted/40 px-3 py-3">
      {items.length ? (
        <>
          What members of {role} see:
          <ul className="mt-1.5 list-disc pl-5 text-muted-foreground">
            {items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-muted-foreground">
          Members of {role} see nothing new. Their Hub works like a stock install.
        </p>
      )}
    </div>
  );
}
