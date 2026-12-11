// Dev only (vite/mockups.ts): the entry for /__mockups/<screen>?state=<state>&theme=light|dark.
// The fake environment must be in place before any app module loads.
import { installWorld } from "./world";

const url = new URL(window.location.href);
localStorage.setItem("t3code:theme", url.searchParams.get("theme") === "dark" ? "dark" : "light");
installWorld();

void import("./app").then(({ start }) =>
  start(url.pathname.split("/")[2] ?? "", url.searchParams.get("state")),
);
