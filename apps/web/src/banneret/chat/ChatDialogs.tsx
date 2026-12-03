// Banneret Hub: Create channel and Start DM, opened from the Chats screen.
import { ChatConversation, ChannelTemplate, type ChannelAction } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useId, useState, type FormEvent, type ReactNode } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Radio, RadioGroup } from "../../components/ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../../components/ui/select";
import { hasRelayPermission, type EnterpriseFeed } from "../useEnterpriseFeed";
import { templates, templateSettings } from "./ChannelSettings";
import { chatRpc, handles, useChatRead } from "./client";
import { OutsideRecipients } from "./OutsideRecipients";
import { chatsChanged } from "./useChats";

const decodeChatConversation = Schema.decodeUnknownSync(ChatConversation);
const isTemplate = Schema.is(ChannelTemplate);
type Template = typeof ChannelTemplate.Type;

/** The templates this person may create a channel from. */
export function offeredTemplates(enterprise: EnterpriseFeed) {
  const flags = enterprise.feed.chatFlags ?? [];
  const can = (permission: string) => hasRelayPermission(enterprise.enrolment.me, permission);
  return templates.filter(([id]) => {
    const { access } = templateSettings(id);
    return (
      (access.visibility === "private"
        ? flags.includes("private_channels") && can("channels.createPrivate")
        : can("channels.createPublic")) &&
      (access.outsiders === "none" || can("channels.openToOutside"))
    );
  });
}

export function canStartDm(enterprise: EnterpriseFeed) {
  const can = (permission: string) => hasRelayPermission(enterprise.enrolment.me, permission);
  return can("dm.start:anyone") || can("dm.start:shared_channel");
}

const TEMPLATE_HELP: Readonly<Record<Template, string>> = {
  general: "Anyone in the company can find it and join.",
  team: "Anyone in the company can find it and join.",
  private: "Only people who are invited can find it.",
  announcement: "Anyone can join. Only channel managers post.",
  shared: "Invite only. Outside collaborators can be invited.",
  community: "Outside collaborators can find it. People ask to join.",
};

/** Sends one create call and hands back the conversation it opened. */
function useCreate(enterprise: EnterpriseFeed, opened: (id: string) => void) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function send(action: ChannelAction) {
    if (pending) return;
    setPending(true);
    try {
      const created = decodeChatConversation(await chatRpc.run(enterprise.target, action));
      chatsChanged();
      opened(created.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPending(false);
    }
  }
  return { pending, error, send };
}

interface DialogProps {
  readonly enterprise: EnterpriseFeed;
  readonly onClose: () => void;
  readonly onOpened: (id: string) => void;
}

function Frame(props: { onClose: () => void; children: ReactNode }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">{props.children}</DialogPopup>
    </Dialog>
  );
}

const Problem = ({ error }: { error: string }) =>
  error ? (
    <p role="alert" className="text-destructive-foreground text-sm">
      {error}
    </p>
  ) : null;

export function CreateChannelDialog({ enterprise, onClose, onOpened }: DialogProps) {
  const available = offeredTemplates(enterprise);
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [template, setTemplate] = useState<Template | undefined>(
    available.some(([id]) => id === "team") ? "team" : available[0]?.[0],
  );
  const { pending, error, send } = useCreate(enterprise, onOpened);
  const id = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() && template)
      void send({ kind: "create", name: name.trim(), purpose: purpose.trim(), template });
  };
  return (
    <Frame onClose={onClose}>
      <form className="contents" onSubmit={submit}>
        <DialogHeader>
          <DialogTitle>Create channel</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={id + "-name"}>Channel name</Label>
              <Input
                id={id + "-name"}
                value={name}
                placeholder="channel-name"
                aria-describedby={id + "-name-help"}
                onChange={(e) => setName(e.target.value)}
              />
              <p id={id + "-name-help"} className="text-muted-foreground text-xs">
                Lowercase letters, numbers and dashes.
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={id + "-purpose"}>Purpose</Label>
              <Input
                id={id + "-purpose"}
                value={purpose}
                placeholder="What the channel is for (optional)"
                onChange={(e) => setPurpose(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>Start from</Label>
              <Select
                value={template ?? null}
                onValueChange={(value) => {
                  if (isTemplate(value)) setTemplate(value);
                }}
              >
                <SelectTrigger aria-label="Start from">
                  {templates.find(([key]) => key === template)?.[1]}
                </SelectTrigger>
                <SelectPopup>
                  {available.map(([key, label]) => (
                    <SelectItem key={key} value={key}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {template && (
                <p className="text-muted-foreground text-xs">{TEMPLATE_HELP[template]}</p>
              )}
            </div>
            <Problem error={error} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || !name.trim() || !template}>
            Create channel
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}

interface Recipient {
  readonly id: string;
  readonly login: string;
  readonly agent?: true;
}

function Recipients(props: {
  options: ReadonlyArray<Recipient>;
  chosen: ReadonlyArray<string>;
  limit: number;
  onChange: (chosen: ReadonlyArray<string>) => void;
}) {
  const single = props.limit === 1;
  const rows = props.options.map((option) => {
    const checked = props.chosen.includes(option.id);
    return (
      <label
        key={option.id}
        className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-accent"
      >
        {single ? (
          <Radio value={option.id} />
        ) : (
          <Checkbox
            checked={checked}
            disabled={!checked && props.chosen.length >= props.limit}
            onCheckedChange={(next) =>
              props.onChange(
                next ? [...props.chosen, option.id] : props.chosen.filter((id) => id !== option.id),
              )
            }
          />
        )}
        <span className="min-w-0 truncate">{option.login}</span>
        {option.agent && (
          <span className="ml-auto flex">
            <Badge variant="outline">Agent</Badge>
          </span>
        )}
      </label>
    );
  });
  return single ? (
    <RadioGroup
      aria-label="Choose recipients"
      value={props.chosen[0] ?? null}
      onValueChange={(value) => props.onChange(typeof value === "string" ? [value] : [])}
    >
      {rows}
    </RadioGroup>
  ) : (
    <div role="group" aria-label="Choose recipients" className="flex flex-col">
      {rows}
    </div>
  );
}

export function StartDmDialog({
  enterprise,
  chats,
  onClose,
  onOpened,
}: DialogProps & {
  /** The person's conversations, or undefined while they load. */
  chats: ReadonlyArray<ChatConversation> | undefined;
}) {
  const flags = enterprise.feed.chatFlags ?? [];
  const me = enterprise.enrolment.me;
  const outside = me?.admission === "outside";
  const can = (permission: string) => hasRelayPermission(me, permission);
  const configurable = flags.includes("chat_policy");
  const group = (!outside || configurable) && flags.includes("group_dms") && can("dm.group");
  const limit = group ? 7 : 1;
  const agentDms =
    flags.includes("agents") &&
    (configurable
      ? flags.includes("dms") && (!outside || can("agents.dm"))
      : !outside && flags.includes("agent_dms"));
  const agents = useChatRead(
    () => (agentDms ? handles(enterprise.target) : Promise.resolve([])),
    String(agentDms) + ":" + (enterprise.feed.chatRevision ?? 0),
  );
  const agentRecipients = (agents.value ?? [])
    .filter(
      (h) =>
        (can("agents.dm") && (configurable || flags.includes("others_agents"))) ||
        (!outside && h.owner === me?.login),
    )
    .map((h) => ({ id: h.id, login: h.login, agent: true as const }));
  const [chosen, setChosen] = useState<ReadonlyArray<string>>([]);
  const { pending, error, send } = useCreate(enterprise, onOpened);
  const list = (options: ReadonlyArray<Recipient>) => (
    <Recipients options={options} chosen={chosen} limit={limit} onChange={setChosen} />
  );
  return (
    <Frame onClose={onClose}>
      <form
        className="contents"
        onSubmit={(event) => {
          event.preventDefault();
          if (chosen.length) void send({ kind: "dm", members: [...chosen] });
        }}
      >
        <DialogHeader>
          <DialogTitle>Start DM</DialogTitle>
          <DialogDescription>
            {group ? "Choose up to 7 people or agents." : "Choose one other person."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {outside ? (
            chats && me ? (
              <OutsideRecipients
                key={JSON.stringify([
                  me.id,
                  me.permissions,
                  enterprise.feed.chatRevision,
                  chats
                    .filter((c) => c.kind === "channel" && c.me.member && !c.archived)
                    .map((c) => c.id),
                ])}
                target={enterprise.target}
                channels={chats}
                personId={me.id}
                includeOutside={can("dm.outsiders")}
              >
                {(people) => list([...people, ...agentRecipients])}
              </OutsideRecipients>
            ) : (
              <p role="status" className="text-muted-foreground text-sm">
                Loading…
              </p>
            )
          ) : (
            list([
              ...(enterprise.feed.team?.value?.people.filter(
                (p) =>
                  p.login !== me?.login &&
                  (!configurable || p.admission !== "outside" || can("dm.outsiders")),
              ) ?? []),
              ...(agentDms ? agentRecipients : []),
            ])
          )}
          <Problem error={error || agents.error || ""} />
        </DialogPanel>
        <DialogFooter>
          <span className="me-auto self-center text-muted-foreground text-xs">
            {chosen.length} chosen
          </span>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || chosen.length === 0}>
            Open conversation
          </Button>
        </DialogFooter>
      </form>
    </Frame>
  );
}
