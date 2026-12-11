// Banneret Hub: Settings → Memory, learning from idle chats and when unused notes fade
// (docs/hub/prd/PRD-MEM-memory-parity.md, S36, S37). Both belong to this machine. Idle learning is off
// until the person turns it on. Only a verified person changes them; the server refuses anyone else.
import type {
  EnvironmentId,
  MemoryLearningSettings,
  MemoryNoteFade,
  MemoryRoundupRequest,
} from "@t3tools/contracts";
import { type FormEvent, useState } from "react";
import { SettingsRow } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { useChatRead } from "../chat/client";
import { callRoundup } from "./client";
import { FADE_FIELDS, fadeText, idleMinutesFrom, noteFadeFrom } from "./logic";

type Save = (change: MemoryRoundupRequest) => Promise<boolean>;

export function MemoryLearningRows(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const { environmentId, label } = props;
  const [saved, setSaved] = useState<MemoryLearningSettings>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const read = useChatRead(async () => {
    const reply = await callRoundup(environmentId, { kind: "read", opening: false });
    if (!reply.ok) throw new Error(reply.message);
    return reply.value;
  }, environmentId);
  const settings = saved ?? read.value?.learning;
  const person = read.value?.person === true && !read.error;
  const save: Save = async (change) => {
    setSaving(true);
    const reply = await callRoundup(environmentId, change);
    setSaving(false);
    if (!reply.ok) {
      setError(reply.message);
      return false;
    }
    setSaved(reply.value.learning);
    setError(undefined);
    return true;
  };
  if (!settings) return null;
  const idleTitle = `Learn from idle chats on ${label}`;
  return (
    <>
      <SettingsRow
        title={idleTitle}
        description="When a chat has been quiet for a while, a memory model reads it for things worth remembering. This makes model calls you did not ask for, and it waits while your usage allowance is low."
        status={
          error ??
          (settings.captureOff
            ? "Learning from chats is off in memory-capture.json, so this does nothing."
            : undefined)
        }
        control={
          person ? (
            <Switch
              aria-label={idleTitle}
              checked={settings.idleLearning}
              disabled={saving}
              onCheckedChange={(next) =>
                void save({
                  kind: "setIdleLearning",
                  idleLearning: next,
                  idleMinutes: settings.idleMinutes,
                })
              }
            />
          ) : (
            <span className="text-muted-foreground text-sm">
              {settings.idleLearning ? "On" : "Off"}
            </span>
          )
        }
      >
        {person && settings.idleLearning ? (
          <IdleMinutes
            key={settings.idleMinutes}
            minutes={settings.idleMinutes}
            saving={saving}
            save={save}
          />
        ) : null}
      </SettingsRow>
      <SettingsRow
        title={`When unused notes fade on ${label}`}
        description="A note nobody uses is marked stale, and later archived. Skills are used less often, so they have their own days."
      >
        {person ? (
          <FadeForm
            key={JSON.stringify(settings.fade)}
            fade={settings.fade}
            saving={saving}
            save={save}
          />
        ) : (
          <p className="pb-3 text-muted-foreground text-sm">{fadeText(settings.fade)}</p>
        )}
      </SettingsRow>
    </>
  );
}

function IdleMinutes(props: {
  readonly minutes: number;
  readonly saving: boolean;
  readonly save: Save;
}) {
  const [draft, setDraft] = useState(String(props.minutes));
  const next = idleMinutesFrom(draft);
  const changed = next !== props.minutes;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (next === null || !changed || props.saving) return;
    void props.save({ kind: "setIdleLearning", idleLearning: true, idleMinutes: next });
  }
  return (
    <form className="flex flex-wrap items-end gap-2 pb-3 text-sm" onSubmit={submit}>
      <label className="grid gap-1">
        Minutes of quiet before a chat is read
        <Input
          size="sm"
          type="number"
          min="5"
          max="10080"
          value={draft}
          disabled={props.saving}
          onChange={(event) => setDraft(event.target.value)}
        />
      </label>
      <Button
        type="submit"
        size="xs"
        variant="outline"
        disabled={next === null || !changed || props.saving}
      >
        Save time
      </Button>
      {next === null ? <p className="basis-full text-xs">Enter 5 to 10080 minutes.</p> : null}
    </form>
  );
}

function FadeForm(props: {
  readonly fade: MemoryNoteFade;
  readonly saving: boolean;
  readonly save: Save;
}) {
  const [draft, setDraft] = useState<Record<keyof MemoryNoteFade, string>>(() => ({
    staleDays: String(props.fade.staleDays),
    archiveDays: String(props.fade.archiveDays),
    skillStaleDays: String(props.fade.skillStaleDays),
    skillArchiveDays: String(props.fade.skillArchiveDays),
  }));
  const next = noteFadeFrom(draft);
  const changed = FADE_FIELDS.some(({ key }) => Number(draft[key]) !== props.fade[key]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (next === null || !changed || props.saving) return;
    void props.save({ kind: "setNoteFade", fade: next });
  }
  return (
    <form className="grid gap-2 pb-3 text-sm" onSubmit={submit}>
      <div className="grid grid-cols-2 gap-2">
        {FADE_FIELDS.map(({ key, label }) => (
          <label key={key} className="grid gap-1">
            {label}
            <Input
              size="sm"
              type="number"
              min="1"
              max="36500"
              value={draft[key]}
              disabled={props.saving}
              onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
            />
          </label>
        ))}
      </div>
      {next === null ? (
        <p className="text-xs">Enter whole days. A note must go stale before it is archived.</p>
      ) : null}
      <Button
        type="submit"
        size="xs"
        variant="outline"
        className="justify-self-end"
        disabled={next === null || !changed || props.saving}
      >
        Save days
      </Button>
    </form>
  );
}
