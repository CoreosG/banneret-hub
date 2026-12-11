import { useFeature } from "../featuresStore";
import { useState } from "react";
import {
  OfficePresence,
  type OfficeSharing,
  type OfficeEdit,
  type BanneretTeam,
  officeMeetingUrlValid,
} from "@t3tools/contracts";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogHeader,
  DialogFooter,
  DialogPanel,
} from "../../components/ui/dialog";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { enrolmentRpc, type RelayTarget } from "../enrolmentStore";
import type { EnterpriseFeed } from "../useEnterpriseFeed";

function useSave(target: RelayTarget) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(action: OfficeEdit) {
    setBusy(true);
    const result = await enrolmentRpc.officeEdit(target, action);
    setMessage(result.ok ? "Saved." : result.message);
    setBusy(false);
    return result.ok;
  }
  return { save, busy, message };
}

function PresenceForm({
  person,
  enterprise,
}: {
  person: BanneretTeam["people"][number];
  enterprise: EnterpriseFeed;
}) {
  const flags = enterprise.feed.team?.value?.office?.flags ?? [];
  // A person who never set one starts on "Not set", which is not a choice.
  const [presence, setPresence] = useState<(typeof OfficePresence.literals)[number] | "">(
    OfficePresence.literals.find((value) => value === person.presence) ?? "",
  );
  const [status, setStatus] = useState(person.status?.text ?? "");
  const { busy, message, save } = useSave(enterprise.target);
  const [changed, setChanged] = useState({ presence: false, status: false });
  const bytes = new TextEncoder().encode(status).length;
  return (
    <form
      className="grid gap-3 rounded-lg border bg-card p-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        void save({
          kind: "presence",
          ...(changed.presence && presence !== "" && flags.includes("presence") && { presence }),
          ...(changed.status &&
            flags.includes("status") && { status: status ? { text: status } : null }),
        }).then((ok) => {
          if (ok) setChanged({ presence: false, status: false });
        });
      }}
    >
      {flags.includes("presence") && (
        <label>
          My presence{" "}
          <select
            disabled={busy}
            className="rounded-md border bg-background px-2 py-1"
            value={presence}
            onChange={(e) => {
              setPresence(e.target.value as Exclude<typeof presence, "">);
              setChanged({ ...changed, presence: true });
            }}
          >
            {presence === "" && (
              <option value="" disabled>
                Not set
              </option>
            )}
            {OfficePresence.literals.map((p) => (
              <option key={p} value={p}>
                {p[0]?.toUpperCase()}
                {p.slice(1)}
              </option>
            ))}
          </select>
        </label>
      )}
      {flags.includes("status") && (
        <label>
          Status line{" "}
          <input
            className="rounded border px-2"
            value={status}
            disabled={busy}
            onChange={(e) => {
              setStatus(e.target.value);
              setChanged({ ...changed, status: true });
            }}
          />
        </label>
      )}
      {bytes > 80 && <p>Status must fit in 80 UTF-8 bytes.</p>}
      <Button
        type="submit"
        className="justify-self-start"
        disabled={busy || bytes > 80 || (!changed.presence && !changed.status)}
      >
        Save presence
      </Button>
      <span role="status">{message}</span>
    </form>
  );
}

function SharingForm({ enterprise }: { enterprise: EnterpriseFeed }) {
  const [choice, choose] = useState<OfficeSharing>(
    enterprise.enrolment.sharing ?? {
      share: enterprise.feed.team?.value?.office?.preset === "community" ? "hidden" : "agents_only",
      shareUsage: false,
    },
  );
  const { busy, save, message } = useSave(enterprise.target);
  const label = enterprise.enrolment.label ?? "This machine";
  const usage = useFeature(enterprise.environmentId, enterprise.workspace.id, "usageDisplay");
  const named = choice.share === "agents_and_name";
  return (
    <section
      id="office-sharing"
      tabIndex={-1}
      className="grid gap-3 rounded-lg border bg-card p-4 text-sm"
    >
      <h3 className="font-medium">Sharing settings</h3>
      <label>
        {enterprise.enrolment.me?.login} on {label}{" "}
        <select
          className="rounded-md border bg-background px-2 py-1"
          aria-label="Machine sharing"
          value={choice.share}
          onChange={(e) => choose({ ...choice, share: e.target.value as OfficeSharing["share"] })}
        >
          <option value="agents_and_name">Shared</option>
          <option value="agents_only">Agents only</option>
          <option value="hidden">Hidden</option>
        </select>
      </label>
      {usage && (
        <label>
          <input
            type="checkbox"
            disabled={choice.share === "hidden"}
            checked={choice.shareUsage}
            onChange={(e) => choose({ ...choice, shareUsage: e.target.checked })}
          />{" "}
          Share usage percentages and stopped-agent reasons
        </label>
      )}
      <div aria-live="polite" className="rounded-md bg-muted p-3">
        <h4 className="font-medium">What others see</h4>
        <p>
          {named
            ? "Agents and machine name: " + label
            : choice.share === "agents_only"
              ? "Agents without the machine name"
              : "No agents or machine name"}
        </p>
        <p>
          Claims: {enterprise.enrolment.me?.login}/
          {named ? label.replace(/[^A-Za-z0-9._-]+/g, "-") : "private"}
        </p>
        {usage && choice.shareUsage && choice.share !== "hidden" && (
          <p>Usage percentages and stopped-agent reasons</p>
        )}
      </div>
      <Button
        className="justify-self-start"
        disabled={busy}
        onClick={() => void save({ kind: "sharing", ...choice })}
      >
        Save sharing
      </Button>
      <span role="status">{message}</span>
    </section>
  );
}

/** Adds, changes or clears the meeting link of one room, or of the office when `board` is null. */
export function MeetingLinkDialog({
  target,
  board,
  url,
  close,
}: {
  target: RelayTarget;
  board: string | null;
  url: string | undefined;
  close: () => void;
}) {
  const [link, setLink] = useState(url ?? "");
  const { save, busy, message } = useSave(target);
  const valid = !link || officeMeetingUrlValid(link);
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{board === null ? "Office meeting link" : "Meeting link"}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (valid)
              void save({ kind: "meeting", board, meetingUrl: link || null }).then(
                (ok) => ok && close(),
              );
          }}
        >
          <DialogPanel>
            <div className="grid gap-2 text-sm">
              <label className="grid gap-1.5">
                <span className="font-medium">Meeting URL</span>
                <Input
                  nativeInput
                  autoFocus
                  value={link}
                  placeholder="https://"
                  aria-invalid={!valid}
                  onChange={(e) => setLink(e.target.value)}
                />
              </label>
              <p className="text-xs text-muted-foreground">
                Leave it empty to remove the link. The Hub opens it in your browser; it has no
                calls.
              </p>
              {!valid && (
                <p role="alert" className="text-xs text-destructive-foreground">
                  Use an HTTPS URL without credentials, up to 300 bytes.
                </p>
              )}
              <span role="status" className="text-xs text-muted-foreground">
                {message}
              </span>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !valid}>
              Save link
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function PresencePrompt({
  enterprise,
  person,
  open,
  close,
}: {
  enterprise: EnterpriseFeed;
  person: BanneretTeam["people"][number];
  open: boolean;
  close: () => void;
}) {
  const flags = enterprise.feed.team?.value?.office?.flags ?? [];
  const [reminder, setReminder] = useState(() =>
    enterprise.feed.team?.value?.office?.flags.includes("presence") &&
    (person.presence === "off" || person.presence === "away")
      ? person.presence
      : null,
  );
  const [changing, change] = useState(false);
  const showReminder =
    enterprise.feed.team?.value?.office?.preset === "company" &&
    !!reminder &&
    !open &&
    !changing &&
    person.presence === reminder;
  function dismiss() {
    setReminder(null);
    change(false);
    close();
  }
  return (
    <Dialog
      open={showReminder || open || changing}
      onOpenChange={(v) => {
        if (!v) dismiss();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {showReminder
              ? "You're shown as " + (reminder === "away" ? "Away" : "Off") + ". Change?"
              : "My presence"}
          </DialogTitle>
        </DialogHeader>
        {showReminder ? (
          <DialogFooter>
            <Button onClick={() => change(true)}>Change</Button>
            <Button variant="outline" onClick={dismiss}>
              Keep {reminder === "away" ? "Away" : "Off"}
            </Button>
          </DialogFooter>
        ) : (
          <DialogPanel>
            <div className="grid gap-4">
              {flags.some((f) => f === "presence" || f === "status") && (
                <PresenceForm enterprise={enterprise} person={person} />
              )}
              {flags.includes("sharing") && <SharingForm enterprise={enterprise} />}
            </div>
          </DialogPanel>
        )}
      </DialogPopup>
    </Dialog>
  );
}
