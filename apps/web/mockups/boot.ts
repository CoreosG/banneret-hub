// Dev only (src/banneret/mockupsEntry.ts): /__mockups/<screen>?state=<state>&theme=light|dark.
// The fake environment and driver must be in place before any app module loads.
import { setMockupDriver } from "~/banneret/mockupsEntry";
import { fakeDriver } from "../test/fakeEnvironment";
import { installWorld } from "./world";

const url = new URL(window.location.href);
localStorage.setItem("t3code:theme", url.searchParams.get("theme") === "dark" ? "dark" : "light");
installWorld();
setMockupDriver(fakeDriver as never);

export const booted = import("./app").then(({ start }) =>
  start(url.pathname.split("/")[2] ?? "", url.searchParams.get("state")),
);
