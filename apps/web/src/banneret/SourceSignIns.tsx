import { T } from "gt-react";
import { readLocalApi } from "../localApi";
import { useEnvironmentFeed, watchFeed } from "./relayFeedStore";
import { useActiveFeature } from "./featuresStore";
// Banneret Hub: this machine's sign-ins to company servers, in Settings and in a thread that needs one.
// The machine holds the sign-in. This page sends a pasted token or address once and never gets one back.
import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  capabilityName,
  providerIntegration,
  type EnvironmentId,
  type RelayCapability,
  type SignInAction,
  type SourceCheck,
  type SourceSignIn,
  type ThreadId,
  type WorkspacePlugin,
  workspaceViewAllowed,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Redacted from "effect/Redacted";
import { KeyRoundIcon, TriangleAlertIcon } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { SettingsSection } from "../components/settings/settingsLayout";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { connectionAtomRuntime } from "../connection/runtime";
import { cn } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useQuietThreadShell } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { RelativeTime } from "./ui/RelativeTime";

const feed = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "Company sign-ins",
  tag: "plugins.signIns",
});
const command = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Change a company sign-in",
  tag: "plugins.signIn",
});

export type SignInAct = (action: SignInAction) => Promise<void>;

const STATES: Record<SourceSignIn["state"], { label: string; tone: string }> = {
  network: { label: "No sign-in needed", tone: "text-muted-foreground" },
  signed_in: { label: "Signed in", tone: "text-success" },
  signed_out: { label: "Signed out", tone: "text-muted-foreground" },
  expired: { label: "Expired", tone: "text-warning" },
  refused: { label: "Refused", tone: "text-destructive" },
};

const explain = ({ state, title }: SourceSignIn) =>
  ({
    network: `${title} knows this machine by your company network.`,
    signed_in: "Agents in your chats use it as you. The sign-in stays on this machine.",
    signed_out: `Agents cannot use ${title} until you sign in.`,
    expired: "Your sign-in ended or was withdrawn. Sign in again.",
    refused: `${title} refused your sign-in. Try again, or ask your company's admin.`,
  })[state];

const capabilityList = (ids: readonly string[]) => {
  const names = ids.flatMap((id) =>
    id in capabilityName ? [capabilityName[id as RelayCapability]] : [],
  );
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
    : (names[0] ?? "");
};

/** The relay's last check of the server, in the person's words. */
const CHECKS: Record<SourceCheck["state"], { text: (check: SourceCheck) => string; tone: string }> =
  {
    unchecked: { text: () => "not checked yet", tone: "text-muted-foreground" },
    checking: { text: () => "checking now", tone: "text-muted-foreground" },
    ok: { text: () => "working", tone: "text-muted-foreground" },
    shape_missing: {
      text: ({ incomplete }) => {
        const names = capabilityList(incomplete ?? []);
        return names ? `some ${names} tools are missing` : "some tools are missing";
      },
      tone: "text-warning",
    },
    degraded: { text: () => "slow to answer", tone: "text-warning" },
    auth_failed: { text: () => "would not let the company check it", tone: "text-destructive" },
    reachable: {
      text: () => "answers, but asks for a sign-in before it shows its tools",
      tone: "text-muted-foreground",
    },
    down: { text: () => "not reachable", tone: "text-destructive" },
  };

function CheckLine({ check }: { check: SourceCheck }) {
  const { text, tone } = CHECKS[check.state];
  return (
    <p data-slot="source-check" className={cn("min-w-0 break-words text-xs", tone)}>
      Company check: {text(check)}
      {check.checkedAt && check.state !== "checking" && (
        <>
          {" · "}
          <RelativeTime at={check.checkedAt} />
        </>
      )}
    </p>
  );
}

const needsPerson = (row: SourceSignIn) => row.state !== "network" && row.state !== "signed_in";
/** Signed in with a button. A relay-issued token is one too: there is nothing to paste. */
const byButton = (row: SourceSignIn) => row.auth === "oauth" || row.issuer === "relay";

/** One company server, its state and what the person can do about it. */
function SignInCard({
  row,
  act,
  heading,
}: {
  row: SourceSignIn;
  act: SignInAct;
  heading?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const target = { relayOrigin: row.relayOrigin, sourceId: row.sourceId };
  async function run(action: SignInAction) {
    setBusy(true);
    setProblem("");
    try {
      await act(action);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Could not change the sign-in.");
    }
    setBusy(false);
  }
  /** Sends what the form holds once, then empties the field. */
  const submit = (action: (value: Redacted.Redacted<string>) => SignInAction) =>
    async function (event: FormEvent<HTMLFormElement>) {
      event.preventDefault();
      const form = event.currentTarget;
      const value = String(new FormData(form).get("value") ?? "").trim();
      if (!value) return;
      await run(action(Redacted.make(value)));
      form.reset();
    };
  const state = STATES[row.state];
  return (
    <section
      aria-label={heading ?? row.title}
      className={cn(
        "grid min-w-0 gap-2 p-3 text-sm",
        heading && "my-2 rounded-lg border border-warning/40 bg-card",
      )}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {heading && <KeyRoundIcon aria-hidden className="size-4 shrink-0 text-warning" />}
        <strong className="min-w-0 break-words">{heading ?? row.title}</strong>
        <span data-slot="sign-in-state" className={cn("ml-auto shrink-0 text-xs", state.tone)}>
          {state.label}
        </span>
      </header>
      <p className="text-muted-foreground text-xs">
        {explain(row)}{" "}
        <span className="break-all">
          {row.company}, {row.address}.
        </span>
      </p>
      {!heading && row.check && <CheckLine check={row.check} />}
      <fieldset disabled={busy} className="grid min-w-0 gap-2">
        {row.state === "signed_in" && row.auth !== "none" && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="justify-self-start"
            aria-label={`Sign out of ${row.title}`}
            onClick={() => void run({ kind: "sign_out", ...target })}
          >
            Sign out
          </Button>
        )}
        {needsPerson(row) && byButton(row) && (
          <>
            {row.problem && <p className="break-words text-xs">{row.problem}</p>}
            <div className="flex flex-wrap items-center gap-2">
              {row.authorizationUrl && (
                <Button
                  size="xs"
                  render={<a href={row.authorizationUrl} target="_blank" rel="noreferrer" />}
                >
                  Open sign-in page
                </Button>
              )}
              <Button
                type="button"
                variant={row.authorizationUrl ? "outline" : "default"}
                size="xs"
                onClick={() => void run({ kind: "start", ...target })}
              >
                {row.authorizationUrl ? "Start again" : `Sign in to ${row.title}`}
              </Button>
            </div>
            {row.authorizationUrl && (
              <form
                className="grid min-w-0 gap-1"
                onSubmit={submit((callbackUrl) => ({ kind: "finish", callbackUrl }))}
              >
                <p className="text-muted-foreground text-xs">
                  Using another device? After you sign in, its browser shows a page that will not
                  load. Copy that page's address and paste it here.
                </p>
                <div className="flex min-w-0 flex-wrap gap-2">
                  <Input
                    name="value"
                    className="min-w-0 max-w-md flex-1"
                    aria-label={`Address from the ${row.title} sign-in`}
                    autoComplete="off"
                    placeholder="http://127.0.0.1:…"
                  />
                  <Button type="submit" variant="outline" size="xs">
                    Finish sign-in
                  </Button>
                </div>
              </form>
            )}
          </>
        )}
        {needsPerson(row) && row.auth === "bearer_per_person" && !byButton(row) && (
          <form
            className="grid min-w-0 gap-1"
            onSubmit={submit((token) => ({ kind: "token", ...target, token }))}
          >
            {row.help && <p className="break-words text-xs">{row.help}</p>}
            <div className="flex min-w-0 flex-wrap gap-2">
              <Input
                name="value"
                type="password"
                autoComplete="new-password"
                className="min-w-0 max-w-md flex-1"
                aria-label={`Access token for ${row.title}`}
              />
              <Button type="submit" size="xs">
                Save token
              </Button>
            </div>
          </form>
        )}
      </fieldset>
      {heading && (
        <p className="text-muted-foreground text-xs">
          Then send your next message. If this chat still lacks its tools, start a new chat.
        </p>
      )}
      {problem && (
        <p role="alert" className="text-destructive text-xs">
          {problem}
        </p>
      )}
    </section>
  );
}

/** What this chat did about the person's own copies of company servers. Nothing is turned off silently. */
function OwnCopyNotes({
  rows,
  nativeToolApprovals,
}: {
  rows: readonly SourceSignIn[];
  nativeToolApprovals: boolean;
}) {
  const noted = rows.flatMap((row) => (row.ownCopy ? [{ ...row, ownCopy: row.ownCopy }] : []));
  return noted.length || nativeToolApprovals ? (
    <section
      aria-label="Company servers"
      className="my-2 grid min-w-0 gap-2 rounded-lg border bg-card p-3 text-sm"
    >
      <strong>Company servers</strong>
      {nativeToolApprovals && (
        <p className="text-xs">
          Company tools use the Hub’s approvals. Cursor handles approvals for its own tools. In Full
          access, the agent’s shell can reach the network directly. Cursor settings from your
          account and project are off for this chat.
        </p>
      )}
      {noted.map(({ relayOrigin, sourceId, title, ownCopy: { settings, off } }) => (
        <p
          key={relayOrigin + sourceId}
          data-slot="own-copy"
          className={cn("min-w-0 break-words text-xs", !off && "flex items-start gap-2")}
        >
          {!off && <TriangleAlertIcon aria-hidden className="size-4 shrink-0 text-warning" />}
          <span className="min-w-0">
            {off
              ? `Your own copy of ${title} is turned off in this chat; the company copy runs through the Hub. It is also in your ${settings} settings, which stay as they are.`
              : `Your own copy of ${title} is also in your ${settings} settings and is still on in this chat. It skips the company's tool access and approvals. Remove it from your ${settings} settings, then start a new chat.`}
          </span>
        </p>
      ))}
    </section>
  ) : null;
}

/** What a thread shows: notes about own copies, then only the servers that wait on the person. */
export function SignInPrompts({
  rows,
  act,
  nativeToolApprovals = false,
}: {
  rows: readonly SourceSignIn[];
  act: SignInAct;
  nativeToolApprovals?: boolean;
}) {
  return (
    <>
      <OwnCopyNotes rows={rows} nativeToolApprovals={nativeToolApprovals} />
      {rows.filter(needsPerson).map((row) => (
        <SignInCard
          key={row.relayOrigin + row.sourceId}
          row={row}
          act={act}
          heading={`${row.title} needs your sign-in`}
        />
      ))}
    </>
  );
}

const actOn =
  (environmentId: EnvironmentId): SignInAct =>
  async (action) => {
    const result = await runAtomCommand(appAtomRegistry, command, {
      environmentId,
      input: { action },
    });
    if (result._tag === "Success") return;
    const error = Cause.squash(result.cause);
    throw new Error(
      typeof error === "object" &&
        error !== null &&
        "detail" in error &&
        typeof error.detail === "string"
        ? error.detail
        : "Could not reach this machine.",
    );
  };

export function ThreadSignIns({
  environmentId,
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const result = useAtomValue(feed({ environmentId, input: { threadId } }));
  const shell = useQuietThreadShell({ environmentId, threadId });
  const provider = useEnvironmentProviders()
    .get(environmentId)
    ?.find((entry) => entry.instanceId === shell?.providerInstanceId);
  return result._tag === "Success" ? (
    <SignInPrompts
      rows={result.value}
      act={actOn(environmentId)}
      nativeToolApprovals={
        result.value.length > 0 &&
        providerIntegration(provider?.driver)?.nativeToolApprovals === true
      }
    />
  ) : null;
}

/** One machine's "Signed in to" list. Nothing shows for a machine without company servers. */
export function SignInSettingsList({
  label,
  rows,
  act,
}: {
  label: string;
  rows: readonly SourceSignIn[];
  act: SignInAct;
}) {
  return rows.length ? (
    <SettingsSection title={`Company servers on ${label}`}>
      {rows.map((row) => (
        <SignInCard key={row.relayOrigin + row.sourceId} row={row} act={act} />
      ))}
    </SettingsSection>
  ) : null;
}

function MachineSignIns({ environmentId, label }: { environmentId: EnvironmentId; label: string }) {
  const result = useAtomValue(feed({ environmentId, input: {} }));
  return result._tag === "Success" ? (
    <SignInSettingsList label={label} rows={result.value} act={actOn(environmentId)} />
  ) : null;
}

const viewCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Open workspace plugin",
  tag: "plugins.view",
});
export function PluginCards({
  entries,
  stale,
  rows,
  open,
}: {
  entries: readonly WorkspacePlugin[];
  stale: boolean;
  rows: readonly SourceSignIn[];
  open: (id: string, url: string) => void;
}) {
  return (
    <ul className="flex flex-col divide-y rounded-md border text-sm">
      {entries.map(({ id, title, mcp, view, background }) => {
        const row = rows.find((item) => item.sourceId === mcp?.sourceId);
        const retired =
          !!mcp?.removalDate && new Date().toISOString().slice(0, 10) > mcp.removalDate;
        const unsupported =
          !!mcp && (mcp.versionStatus === "unsupported" || mcp.contractVersion !== 1 || retired);
        const offline =
          stale ||
          unsupported ||
          (mcp &&
            (!row ||
              row.check?.state === "down" ||
              row.check?.state === "shape_missing" ||
              !!mcp.missingTools?.length));
        return (
          <li className="flex flex-col gap-1 p-3 wrap-anywhere" key={id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="min-w-0">{title}</strong>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-medium ${offline ? "bg-muted text-muted-foreground" : row && needsPerson(row) ? "bg-warning/15 text-foreground" : "bg-success/15 text-foreground"}`}
              >
                {offline ? (
                  <T>Unavailable</T>
                ) : row && needsPerson(row) ? (
                  <T>Sign in</T>
                ) : (
                  <T>Ready</T>
                )}
              </span>
            </div>
            {stale && (
              <p>
                <T>Reconnect to refresh access.</T>
              </p>
            )}
            {unsupported && (
              <p>
                Contract {mcp.contractVersion} · supported {mcp.minVersion ?? 1}–
                {mcp.maxVersion ?? 1}
              </p>
            )}
            {mcp?.removalDate && (
              <p>
                <T>Last supported day</T> · {mcp.removalDate} UTC
              </p>
            )}
            {mcp?.tools?.length ? (
              <p className="font-mono text-xs text-muted-foreground">{mcp.tools.join(", ")}</p>
            ) : null}
            {mcp?.missingTools?.length ? (
              <p>
                <T>Missing tools</T> · {mcp.missingTools.join(", ")}
              </p>
            ) : null}
            {row && needsPerson(row) && !offline && (
              <p className="text-muted-foreground">
                <T>Sign in under Settings → Chat → Company servers.</T>
              </p>
            )}
            {background && (
              <p>
                <T>Health observer</T> · {background.healthSourceId}
              </p>
            )}
            {view && workspaceViewAllowed(view.url) && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="h-auto min-h-7 max-w-full self-start whitespace-normal wrap-anywhere"
                aria-label={`Open ${title}`}
                disabled={stale}
                onClick={() => open(id, view.url)}
              >
                <T>Open in browser</T> · {new URL(view.url).host}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function WorkspaceCards({
  environmentId,
  relayOrigin,
  entries,
  stale,
  rows = [],
}: {
  rows?: readonly SourceSignIn[];
  environmentId: EnvironmentId;
  relayOrigin: string;
  entries: readonly WorkspacePlugin[];
  stale: boolean;
}) {
  const [error, setError] = useState(false);
  async function open(id: string, url: string) {
    setError(false);
    const allowed = await runAtomCommand(appAtomRegistry, viewCommand, {
      environmentId,
      input: { relayOrigin, id, url },
    });
    if (allowed._tag !== "Success" || allowed.value !== url || !workspaceViewAllowed(url))
      return setError(true);
    try {
      await readLocalApi()?.shell.openExternal(url);
    } catch {
      setError(true);
    }
  }
  return (
    <>
      <PluginCards
        entries={entries}
        rows={rows}
        stale={stale}
        open={(id, url) => void open(id, url)}
      />
      {error && (
        <p role="alert">
          <T>Could not open the link. Refresh this workspace and try again.</T>
        </p>
      )}
    </>
  );
}

function ConnectedCards(props: Parameters<typeof WorkspaceCards>[0]) {
  const result = useAtomValue(feed({ environmentId: props.environmentId, input: {} }));
  if (result._tag === "Initial")
    return (
      <p role="status" className="text-muted-foreground">
        Checking company sign-ins…
      </p>
    );
  return (
    <WorkspaceCards
      {...props}
      rows={
        result._tag === "Success"
          ? result.value.filter((row) => row.relayOrigin === props.relayOrigin)
          : []
      }
    />
  );
}

export function WorkspacePlugins({
  environmentId,
  relayOrigin,
}: {
  environmentId: EnvironmentId;
  relayOrigin: string;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hold a relay subscription while the dialog shows a company, even without an active tab after choosing Later
  useEffect(() => watchFeed({ environmentId, relayOrigin }), [environmentId, relayOrigin]);
  const state = useEnvironmentFeed({ environmentId, relayOrigin });
  const entries = state.workspacePlugins ?? [];
  const chat = state.elsewhere?.chat;
  const tasks = state.elsewhere?.tasks;
  if (!entries.length && !chat && !tasks)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {state.live
          ? "Your company has no integrations configured."
          : "Waiting for company integrations. Check your connection and company sign-in."}
      </p>
    );
  const stale = !state.live || !!state.pluginsStale || !!state.unreachable;
  const Cards = entries.some((entry) => !!entry.mcp) && !stale ? ConnectedCards : WorkspaceCards;
  return (
    <section className="flex flex-col gap-2 text-sm">
      <h3 className="font-medium">
        <T>Company integrations</T> · {entries.length}
      </h3>
      <p className="text-muted-foreground">Your company manages this list.</p>
      {chat?.owner === "external" && (
        <p>
          {chat.title} ·{" "}
          <T>
            Use external chat. Native wake, asks, replies, hand-offs and reviews are unavailable.
          </T>
        </p>
      )}
      {tasks?.owner === "external" && (
        <p>
          {tasks.title} ·{" "}
          <T>
            External tasks have no native hand-offs, Project conversion, status retries or
            guaranteed feed and map updates.
          </T>
        </p>
      )}
      {chat?.owner === "off" && (
        <p>
          <T>Chat is off.</T>
        </p>
      )}
      {tasks?.owner === "off" && (
        <p>
          <T>Tasks are off.</T>
        </p>
      )}
      {entries.length > 0 && (
        <Cards
          environmentId={environmentId}
          relayOrigin={relayOrigin}
          entries={entries}
          stale={stale}
        />
      )}
    </section>
  );
}

export function CompanySignInSettings() {
  const integrations = useActiveFeature("providerIntegrations");
  const plugins = useActiveFeature("plugins");
  return integrations && plugins ? <CompanySignInSettingsContent /> : null;
}

function CompanySignInSettingsContent() {
  const { scope, connectedEnvironments } = useSettingsScope();
  return scope.kind === "all" || scope.kind === "environment"
    ? connectedEnvironments.map(({ environmentId, label }) => (
        <MachineSignIns key={environmentId} environmentId={environmentId} label={label} />
      ))
    : null;
}
