// Banneret Hub: a Solo plugin built for a version that is being retired, or no longer accepted. A
// short badge and one plain sentence; the server's own sentence is in the tooltip.
import { useSyncExternalStore } from "react";
import { CircleXIcon, TriangleAlertIcon } from "lucide-react";

import { Badge } from "../components/ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";

export type PluginVersionStatus = "retiring" | "refused";

const utcDay = () => new Date().toISOString().slice(0, 10);
const noDates = () => () => {};
function subscribeDay(notify: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  const schedule = () => {
    const midnight = new Date();
    midnight.setUTCHours(24, 0, 0, 0);
    timer = setTimeout(refresh, Math.max(1, midnight.getTime() - Date.now()));
  };
  function refresh() {
    clearTimeout(timer);
    notify();
    schedule();
  }
  schedule();
  document.addEventListener("visibilitychange", refresh);
  return () => {
    document.removeEventListener("visibilitychange", refresh);
    clearTimeout(timer);
  };
}

/** Keep an open workspace dialog in sync with the server's UTC retirement dates. */
export function usePluginDay(hasDates: boolean) {
  return useSyncExternalStore(hasDates ? subscribeDay : noDates, utcDay, utcDay);
}

/** "2027-06-30" as "30 June 2027". The day is a UTC calendar day, so no time zone moves it. */
export const pluginDate = (day: string) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));

export function PluginVersionBadge({ status }: { readonly status: PluginVersionStatus }) {
  return status === "refused" ? (
    <Badge variant="error" className="ms-2">
      <CircleXIcon />
      Not used
    </Badge>
  ) : (
    <Badge variant="warning" className="ms-2">
      <TriangleAlertIcon />
      Update needed
    </Badge>
  );
}

/** Under the plugin. A refused one stays listed so it can be removed. */
export function PluginVersionNote({
  status,
  until,
  writable,
  serverSentence,
}: {
  readonly status: PluginVersionStatus;
  /** The last date a retiring plugin works. */
  readonly until?: string;
  readonly writable: boolean;
  readonly serverSentence: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <p
            className={
              status === "refused"
                ? "text-destructive-foreground text-xs"
                : "text-warning-foreground text-xs"
            }
          />
        }
      >
        {status === "refused"
          ? writable
            ? "New chats don't get it. Remove it, then add a newer version."
            : "New chats don't get it. Ask someone with write access to update it."
          : `Works until ${until}. Ask its maker for a newer version.`}
      </TooltipTrigger>
      <TooltipPopup>{serverSentence}</TooltipPopup>
    </Tooltip>
  );
}

/** Shown when adding a plugin made for a version this app does not accept. */
export function PluginVersionRefusedError({ detail }: { detail: string }) {
  return (
    <p role="alert" className="text-destructive text-sm">
      {detail} Check for a Hub update or ask the provider for a compatible plugin.
    </p>
  );
}
