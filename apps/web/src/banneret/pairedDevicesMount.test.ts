// The list of devices to confirm must be mounted on the Access page itself: the page returns before the
// Environments page's extras (the first version of the list sat there, out of reach on the desktop).
// oxlint-disable-next-line effecttsgo/node-builtin-import -- reads a source file in a node test
import * as NodeFS from "node:fs";
import { expect, it } from "vite-plus/test";

it("Settings → Access mounts the devices to confirm for the environment it shows", () => {
  const source = NodeFS.readFileSync(
    new URL("../components/settings/ConnectionsSettings.tsx", import.meta.url),
    "utf8",
  );
  const start = source.indexOf("const primarySettings = (");
  const end = source.indexOf("if (showsAccess) return", start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  // Inside what the Access page returns, with the environment the page shows.
  expect(source.slice(start, end)).toContain(
    "<Banneret.AccessDevices environmentId={accessEnvironmentId} primary={primaryEnvironmentId} />",
  );
  expect(source.slice(end, end + 200)).toContain("primarySettings");
});
