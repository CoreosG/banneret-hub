// Windows ends the scenario launcher without running its JS finalizers. Keep a private job
// handle in that process so Windows also closes Vite and the server when the launcher dies.
import * as NodeModule from "node:module";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

if (Effect.runSync(HostProcess.isWindows)) {
  if (Effect.runSync(HostProcess.Architecture) === "ia32")
    throw new Error("Regression jobs require 64-bit Windows.");
  // Use the same native binding as the Hub server. No native module is loaded by the test runner.
  const { open, load, DataType } = NodeModule.createRequire(
    new URL("../../../apps/server/package.json", import.meta.url),
  )("ffi-rs");
  const library = "hub-regression-job";
  open({ library, path: "kernel32.dll" });
  const handle = DataType.BigInt;
  const call = (funcName, retType, paramsType, paramsValue) =>
    load({ library, funcName, retType, paramsType, paramsValue });
  const job = call("CreateJobObjectW", handle, [handle, handle], [0n, 0n]);
  if (!job) throw new Error("Could not create the regression job.");

  // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on 64-bit Windows. LimitFlags follows two LARGE_INTEGERs.
  const limits = Buffer.alloc(144);
  limits.writeUInt32LE(0x2000, 16); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
  const configured = call(
    "SetInformationJobObject",
    DataType.I32,
    [handle, DataType.U32, DataType.U8Array, DataType.U32],
    [job, 9, limits, limits.length],
  );
  if (!configured) throw new Error("Could not enable regression job cleanup.");
  const current = call("GetCurrentProcess", handle, [], []);
  if (!call("AssignProcessToJobObject", DataType.I32, [handle, handle], [job, current])) {
    throw new Error("Could not place the regression launcher in its private job.");
  }
  // Leave the non-inheritable handle open for the launcher's lifetime.
}
