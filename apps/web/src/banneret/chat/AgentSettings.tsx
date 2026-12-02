import { Link } from "@tanstack/react-router";
import { PauseControls } from "../Pause";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Switch } from "../../components/ui/switch";
import "./chat.css";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { AskSettings } from "./AskSettings";
import { CallApprovals } from "../CallApprovals";
import { ThreadToolLevels } from "../ThreadToolLevels";
import { ThreadSignIns } from "../SourceSignIns";
import { MemoryStrip } from "../MemoryStrip";
import { ChatHandle, ChatSettings, type EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ThreadTimeline as Timeline } from "../../components/chat/ThreadTimeline";
import { type ComponentProps, useState } from "react";
import { useEnterpriseFeed, type EnterpriseFeed } from "../useEnterpriseFeed";
import { feedRpc } from "../relayFeedStore";
import { chatRpc, useChatRead } from "./client";
const decodeSettings = Schema.decodeUnknownSync(ChatSettings);
const decodeHandle = Schema.decodeUnknownOption(ChatHandle);

type Section = "wake" | "chat";

/**
 * The person's settings, which the relay saves whole. The controls stay off from a save until the
 * read that follows it lands: a change made in between would send the old copy and undo the first.
 */
function useDmSettings(enterprise: EnterpriseFeed) {
  const [revision, refresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ section: Section; message: string }>();
  const setting = useChatRead(
    async () => ({
      saved: revision,
      value: decodeSettings(await chatRpc.run(enterprise.target, { kind: "dmSettings" })),
    }),
    revision + ":" + (enterprise.feed.chatRevision ?? 0),
  );
  const settings = setting.value?.value;
  // A failed re-read re-enables the controls: its error is on screen and they cannot do better.
  const pending = saving || (setting.value?.saved !== revision && !setting.error);
  async function save(action: Parameters<typeof chatRpc.run>[1], section: Section) {
    setSaving(true);
    try {
      await chatRpc.run(enterprise.target, action);
      refresh((n) => n + 1);
      setFailure(undefined);
    } catch (e) {
      setFailure({ section, message: String(e) });
    }
    setSaving(false);
  }
  return { settings, pending, save, failure, readError: setting.error };
}

/** The person's default for new agents, and the button that applies it to the existing ones. */
function WakeDefault({
  settings,
  save,
}: {
  settings: ChatSettings | undefined;
  save: (action: Parameters<typeof chatRpc.run>[1]) => Promise<void>;
}) {
  return (
    <>
      <label>
        Who can wake new agents{" "}
        <select
          aria-label="Who can wake new agents"
          value={settings?.agentWakeDefault ?? "everyone"}
          onChange={(e) =>
            settings &&
            void save({
              kind: "setDmSettings",
              settings: { ...settings, agentWakeDefault: wakeValue(e.target.value) },
            })
          }
        >
          <WakeOptions />
        </select>
      </label>
      <Button
        size="xs"
        variant="outline"
        onClick={() =>
          settings && void save({ kind: "applyWake", wake: settings.agentWakeDefault })
        }
      >
        Apply to all my agents
      </Button>
    </>
  );
}

/**
 * Settings > Chat: the person's choices for their agents in company chat. Both sections always
 * render, so a settings search has somewhere to land. They share one copy of the settings, which
 * the relay saves whole: two copies would undo each other's changes.
 */
export function AgentWakeSetting() {
  const enterprise = useEnterpriseFeed();
  const flags = enterprise?.feed.chatFlags ?? [];
  if (enterprise && (flags.includes("agent_inbox") || offersAgentChat(flags)))
    return <MyAgentSettings key={enterprise.target.relayOrigin} enterprise={enterprise} />;
  return (
    <>
      <SettingsSection id="agent-wake" title="Wake agents">
        <NoWake />
      </SettingsSection>
      <SettingsSection id="agent-chat" title="Agents in company chat">
        <NoAgentChat />
      </SettingsSection>
    </>
  );
}

const offersAgentChat = (flags: ReadonlyArray<string>) =>
  flags.includes("agents") &&
  (flags.includes("agent_inbox") || flags.includes("agent_owner_dm_read"));

const NoWake = () => (
  <SettingsRow
    title="Who can wake your agents"
    description="Switch to a company workspace whose relay delivers messages to agents to choose this."
  />
);
const NoAgentChat = () => (
  <SettingsRow
    title="Your agents in company chat"
    description="Switch to a company workspace whose relay offers agents in chat to choose this."
  />
);

function MyAgentSettings({ enterprise }: { enterprise: EnterpriseFeed }) {
  const { settings, pending, save: saveIn, failure, readError } = useDmSettings(enterprise);
  const flags = enterprise.feed.chatFlags ?? [];
  // A section shows the error of its own save; a failed read shows once, in the first section.
  const firstSection: Section = flags.includes("agent_inbox") ? "wake" : "chat";
  const errorIn = (section: Section) =>
    failure
      ? failure.section === section
        ? failure.message
        : ""
      : section === firstSection
        ? (readError ?? "")
        : "";
  const saveWake = (action: Parameters<typeof chatRpc.run>[1]) => saveIn(action, "wake");
  const save = (action: Parameters<typeof chatRpc.run>[1]) => saveIn(action, "chat");
  const name = enterprise.workspace.name;
  const disabled = !settings || pending;
  return (
    <>
      <SettingsSection id="agent-wake" title="Wake agents">
        {flags.includes("agent_inbox") ? (
          <SettingsRow
            title={`Who can wake your agents in ${name}`}
            description={
              flags.includes("agents")
                ? "The default for new agents. Change one agent from its thread header."
                : "The default for new agents. This relay does not offer a separate setting for each agent yet."
            }
            status={errorIn("wake")}
            control={
              <fieldset className="flex flex-wrap items-center gap-2 text-xs" disabled={disabled}>
                <WakeDefault settings={settings} save={saveWake} />
              </fieldset>
            }
          />
        ) : (
          <NoWake />
        )}
      </SettingsSection>
      <SettingsSection id="agent-chat" title="Agents in company chat">
        {!offersAgentChat(flags) && <NoAgentChat />}
        {offersAgentChat(flags) && flags.includes("agent_owner_dm_read") && (
          <SettingsRow
            title="My agents can read my DMs"
            description={`In ${name}. Everyone in a DM sees that your agents can read it.`}
            status={errorIn("chat")}
            control={
              <Switch
                aria-label="My agents can read my DMs"
                disabled={disabled}
                checked={settings?.agentsReadMyDms ?? false}
                onCheckedChange={(agentsReadMyDms) =>
                  settings &&
                  void save({
                    kind: "setDmSettings",
                    settings: { ...settings, agentsReadMyDms },
                  })
                }
              />
            }
          />
        )}
        {settings && offersAgentChat(flags) && flags.includes("agent_asks") && (
          <SettingsRow
            title="Asks and auto-accept rules"
            description="What other people's agents may ask yours, and what is accepted without a click."
          >
            <fieldset data-agent-ask-settings className="pb-3 text-xs" disabled={pending}>
              <AskSettings
                enterprise={enterprise}
                policy={settings.agentAsks}
                save={(agentAsks) =>
                  void save({ kind: "setDmSettings", settings: { ...settings, agentAsks } })
                }
              />
            </fieldset>
          </SettingsRow>
        )}
        {settings && offersAgentChat(flags) && flags.includes("handoffs") && (
          <SettingsRow
            title="Automatically accept hand-offs from"
            description="Their hand-offs to you start without a click."
          >
            <AutoHandoffs
              enterprise={enterprise}
              settings={settings}
              disabled={pending}
              save={save}
            />
          </SettingsRow>
        )}
      </SettingsSection>
    </>
  );
}

function AutoHandoffs({
  enterprise,
  settings,
  disabled,
  save,
}: {
  enterprise: EnterpriseFeed;
  settings: ChatSettings;
  disabled: boolean;
  save: (action: Parameters<typeof chatRpc.run>[1]) => Promise<void>;
}) {
  const people =
    enterprise.feed.team?.value?.people.filter((p) => p.id !== enterprise.enrolment.me?.id) ?? [];
  if (!people.length)
    return <p className="pb-3 text-muted-foreground text-xs">No one else to choose yet.</p>;
  return (
    <fieldset
      aria-label="Automatically accept hand-offs from"
      className="flex flex-wrap gap-x-4 gap-y-2 pb-3 text-xs"
      disabled={disabled}
    >
      {people.map((p) => {
        const rules = settings.agentAsks.auto;
        const checked = rules.some(
          (r) =>
            "person" in r.from && r.from.person.id === p.id && r.kinds.some((k) => k === "handoff"),
        );
        return (
          <label key={p.id} className="flex items-center gap-1.5">
            <Checkbox
              checked={checked}
              disabled={disabled}
              onCheckedChange={() => {
                const auto: typeof rules = checked
                  ? rules
                      .map((r) =>
                        "person" in r.from && r.from.person.id === p.id
                          ? { from: r.from, kinds: r.kinds.filter((k) => k !== "handoff") }
                          : r,
                      )
                      .filter((r) => r.kinds.length)
                  : [
                      ...rules,
                      { from: { person: { id: p.id, login: p.login } }, kinds: ["handoff"] },
                    ];
                void save({
                  kind: "setDmSettings",
                  settings: { ...settings, agentAsks: { ...settings.agentAsks, auto } },
                });
              }}
            />
            {p.login}
          </label>
        );
      })}
    </fieldset>
  );
}
export function wakeValue(value: FormDataEntryValue | null) {
  return value === "owner" || value === "nobody" ? value : "everyone";
}
const wakeLabels = { everyone: "Everyone", owner: "Only me", nobody: "Nobody" } as const;
export function WakeOptions() {
  return Object.entries(wakeLabels).map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ));
}

export function AgentThreadHeader({
  environmentId,
  thread,
}: {
  environmentId: EnvironmentId;
  thread: string;
}) {
  const enterprise = useEnterpriseFeed();
  if (enterprise?.environmentId !== environmentId) return null;
  if (enterprise.feed.chatFlags?.includes("agents"))
    return (
      <ThreadSettings
        key={enterprise.target.relayOrigin + thread}
        enterprise={enterprise}
        thread={thread}
      />
    );
  // A relay with an agent inbox but no per-agent handles still has the person's wake default.
  return enterprise.feed.chatFlags?.includes("agent_inbox") ? (
    <Link
      className="text-xs underline"
      to="/settings/chat"
      hash="agent-wake"
      hashScrollIntoView={false}
    >
      Wake settings
    </Link>
  ) : null;
}
function ThreadSettings({ enterprise, thread }: { enterprise: EnterpriseFeed; thread: string }) {
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const state = useChatRead(
    () => chatRpc.run(enterprise.target, { kind: "threadChat", thread }),
    [thread, revision, enterprise.feed.chatRevision].join(":"),
  );
  const h = Option.getOrUndefined(decodeHandle(state.value));
  const defaults = useChatRead(
    async () =>
      state.value && !h
        ? decodeSettings(await chatRpc.run(enterprise.target, { kind: "dmSettings" }))
            .agentWakeDefault
        : null,
    [Boolean(state.value), h?.id, revision].join(":"),
  );
  const feed = enterprise.feed;
  const direct = feed.needs?.find(
    (item) => item.kind === "agent_inbox" && item.handleId === h?.id,
  )?.count;
  const more = useChatRead(async () => {
    if (!h || direct !== undefined || !feed.chatFlags?.includes("agent_inbox")) return undefined;
    let cursor = feed.needsNextCursor;
    while (cursor) {
      const page = (await feedRpc.needs(enterprise.target, cursor))?.value;
      if (!page) break;
      const item = page.items.find((item) => item.kind === "agent_inbox" && item.handleId === h.id);
      if (item) return item.count;
      cursor = page.nextCursor;
    }
    return undefined;
  }, [h?.id, direct, feed.needsFetchedAt, feed.needsNextCursor].join(":"));
  const waiting = direct ?? more.value;
  if (!state.value) return null;
  return (
    <details
      className="relative text-xs"
      onToggle={(e) => {
        if (e.currentTarget.open) refresh((n) => n + 1);
      }}
    >
      <summary className="cursor-pointer">
        {h ? h.owner.login + "/" + (h.shortName ?? h.claimName) : "Give a chat name"}
        {(h?.wake ?? defaults.value) && ` · Wake: ${wakeLabels[h?.wake ?? defaults.value!]}`}{" "}
        {waiting ? <b>{waiting} waiting</b> : null}
      </summary>
      <form
        key={[h?.shortName, h?.wake, defaults.value].join(":")}
        className="absolute right-0 z-30 grid w-64 gap-3 rounded-md border bg-popover p-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          setPending(true);
          try {
            await chatRpc.run(enterprise.target, {
              kind: "threadChat",
              thread,
              settings: {
                name: String(data.get("name") ?? ""),
                wake: wakeValue(data.get("wake")),
              },
            });
            refresh((n) => n + 1);
            setError("");
          } catch (e) {
            setError(String(e));
          }
          setPending(false);
        }}
      >
        <label>
          Chat name{" "}
          <input
            name="name"
            pattern={"[a-z0-9][a-z0-9\\-]{0,31}"}
            defaultValue={h?.shortName ?? ""}
            placeholder={h?.claimName ?? "builder"}
          />
        </label>
        <label>
          Who can wake this agent{" "}
          <select
            aria-label="Who can wake this agent"
            name="wake"
            defaultValue={h?.wake ?? defaults.value ?? "everyone"}
          >
            <WakeOptions />
          </select>
        </label>
        <button disabled={pending || (!h && !defaults.value)}>Save</button>
        {error && <span role="alert">{error}</span>}
      </form>
    </details>
  );
}

export function ThreadTimeline(props: ComponentProps<typeof Timeline>) {
  const thread = props.draftEntries === null ? props.threadDetailRef : null;
  if (!thread) return <Timeline {...props} />;
  return (
    <MemoryStrip
      key={thread.environmentId + ":" + thread.threadId}
      {...thread}
      working={props.isWorking}
      renderTimeline={(cards) => (
        <>
          <header className="py-1 text-xs">
            <div className="chat-content-lane flex flex-wrap items-center gap-3 px-4">
              <ThreadToolLevels {...thread} />
              <AgentThreadHeader environmentId={thread.environmentId} thread={thread.threadId} />
              <div className="ml-auto">
                <PauseControls key={thread.environmentId} id={thread.environmentId} size="xs" />
              </div>
            </div>
          </header>
          <Timeline
            {...props}
            footer={
              <>
                {props.footer}
                {cards}
                <ThreadSignIns {...thread} />
                <CallApprovals {...thread} />
              </>
            }
          />
        </>
      )}
    />
  );
}
