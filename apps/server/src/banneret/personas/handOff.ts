// Banneret Hub: what a persona's duty tells the next one, and what a bundle's settings say about the
// duty loop. docs/hub/map/orchestrators.md, "The duty loop".
import type {
  PersonaHubAction,
  PersonaHubNote,
  PersonaHubRequest,
  PersonaHubSettings,
} from "@t3tools/contracts";

export interface DutyPlan {
  /** Where the persona's work runs. Absent: wherever the duty is held. */
  readonly runsOn?: "shared" | "sandbox" | "nowhere";
  /** How often the duty looks at what its instructions watch. Absent: it does not. */
  readonly watchMinutes?: number;
}

const MIN_WATCH_MINUTES = 15;

/** Without these two settings the loop only does what is in the queue, wherever the duty is held. */
export function dutyPlan(settings: Readonly<Record<string, unknown>>): DutyPlan {
  const { dutyRunsOn, dutyWatchMinutes } = settings;
  return {
    // A value this build does not know keeps the work waiting, rather than running it anywhere.
    ...(dutyRunsOn !== undefined && {
      runsOn: dutyRunsOn === "shared" || dutyRunsOn === "sandbox" ? dutyRunsOn : "nowhere",
    }),
    ...(typeof dutyWatchMinutes === "number" &&
      dutyWatchMinutes > 0 && {
        watchMinutes: Math.max(MIN_WATCH_MINUTES, dutyWatchMinutes),
      }),
  };
}

type DutySettings = NonNullable<NonNullable<PersonaHubSettings["bundle"]>["duty"]>;

/** The two settings as the settings screen shows them: what the loop would do with them. */
export function dutySettingsOf(settings: Readonly<Record<string, unknown>>): DutySettings {
  const { runsOn = "any", watchMinutes = null } = dutyPlan(settings);
  return { runsOn, watchMinutes };
}

/** A bundle's settings with the two as chosen on that screen. Every other setting stays. */
export function withDutySettings<Value>(
  settings: Readonly<Record<string, Value>>,
  {
    watchMinutes,
    runsOn,
  }: Pick<Extract<PersonaHubAction, { kind: "saveDutySettings" }>, "watchMinutes" | "runsOn">,
) {
  const { dutyWatchMinutes: _watch, dutyRunsOn: _runs, dutySavedAt: _saved, ...rest } = settings;
  return {
    ...rest,
    ...(watchMinutes !== null && { dutyWatchMinutes: watchMinutes }),
    ...(runsOn !== "any" && { dutyRunsOn: runsOn }),
  };
}

const STATUS = {
  accepted: { done: false, label: "Accepted, not done yet" },
  working: { done: false, label: "Being worked on" },
  waiting: { done: false, label: "Waiting for a holder on a machine the settings allow" },
  unfinished: { done: false, label: "A run did not finish" },
  unposted: { done: false, label: "Done, report not posted" },
  declined: { done: true, label: "Declined" },
  reported: { done: true, label: "Reported" },
  discarded: { done: true, label: "Report discarded" },
} as const;

/** Where one request stands, as this duty last saw it. */
export interface HandOffEntry {
  readonly status: keyof typeof STATUS;
  readonly subject: string;
}

/** The kind of request and who asked: never the request's words, or anything a run wrote. */
export const subjectOf = ({ requestType, requester }: PersonaHubRequest) =>
  `${requestType} from ${requester.login}`;

const LIMIT = 4000;
/** A line written here, by this duty or an earlier one. */
const OWN_LINE = /^- .* \[[A-Za-z0-9_-]{1,64}\]$/;

/**
 * The note the next holder starts from: the saved one, with one line for each request this duty
 * touched since. A request's newer line replaces its older one. When a list is full, the oldest of
 * these lines go first; what a person wrote stays.
 */
export function handOffNote(
  saved: PersonaHubNote | undefined,
  entries: ReadonlyMap<string, HandOffEntry>,
): PersonaHubNote | undefined {
  if (entries.size === 0) return saved;
  const list = (text: string, done: boolean) => {
    const lines = [
      ...(text ? text.split("\n") : []).filter(
        (line) => ![...entries.keys()].some((id) => line.endsWith(` [${id}]`)),
      ),
      ...[...entries].flatMap(([id, { status, subject }]) =>
        STATUS[status].done === done ? [`- ${STATUS[status].label}: ${subject} [${id}]`] : [],
      ),
    ];
    while (lines.join("\n").length > LIMIT) {
      const oldest = lines.findIndex((line) => OWN_LINE.test(line));
      if (oldest < 0) break;
      lines.splice(oldest, 1);
    }
    return lines.join("\n").slice(0, LIMIT);
  };
  return {
    goal: saved?.goal ?? "",
    done: list(saved?.done ?? "", true),
    next: list(saved?.next ?? "", false),
  };
}
