import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useEnvironmentQuery } from "../state/query";
import { sourceControlEnvironment } from "../state/sourceControl";

/** A tracker account signed in on a machine, named as its driver names the tracker. */
export interface TrackerLogin {
  readonly label: string;
  readonly login: string;
}

/** Every source control provider signed in on the machine, in the server's order. */
export function useTrackerLogins(environmentId: EnvironmentId | null): ReadonlyArray<TrackerLogin> {
  const discovery = useEnvironmentQuery(
    environmentId === null
      ? null
      : sourceControlEnvironment.discovery({ environmentId, input: {} }),
  );
  return (discovery.data?.sourceControlProviders ?? []).flatMap((item) => {
    const login = item.auth.status === "authenticated" ? Option.getOrNull(item.auth.account) : null;
    return login === null ? [] : [{ label: item.label, login }];
  });
}

/** True when a tracker login is the relay login, false when every signed-in one differs, null when none. */
export function accountMatch(logins: ReadonlyArray<TrackerLogin>, relay: string | undefined) {
  const wanted = relay?.trim().toLowerCase();
  if (!wanted || logins.length === 0) return null;
  return logins.some((entry) => entry.login.toLowerCase() === wanted);
}
