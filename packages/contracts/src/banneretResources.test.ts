import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { PoolResources, SandboxReceipt } from "./banneretResources.ts";

const decodePool = Schema.decodeUnknownSync(PoolResources);
const decodeBooking = Schema.decodeUnknownSync(SandboxReceipt);

it("keeps optional Pool policy and host fields on the client wire", () => {
  const decoded = decodePool({
    hosts: [],
    bookings: [],
    sandboxes: { images: [], wait_limit: "none", required: "on" },
    me: {
      workspaces: [
        {
          hostId: "dev",
          state: "active",
          resources: {
            disk: null,
            inodes: null,
            warnings: { memory: true, cpu: false, pids: false, pressure: false, oomKill: true },
          },
        },
      ],
    },
  });
  expect(decoded.sandboxes).toEqual({ images: [], wait_limit: "none", required: "on" });
  expect(decoded.me.workspaces[0]?.resources?.warnings?.oomKill).toBe(true);
  const booking = {
    id: "booking",
    state: "running",
    taskId: null,
    place: null,
    waitSeconds: null,
    machineId: "sandbox",
    endsAt: null,
    reason: null,
    missingSignIns: ["codex"],
  };
  expect(decodeBooking(booking)).toEqual(booking);
});
