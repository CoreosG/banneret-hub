// oxlint-disable effecttsgo/node-builtin-import -- Runs the real script, as launchd would.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeChildProcess from "node:child_process";

import * as BootService from "../../cloud/bootService.ts";
import { loginItemCurrent, writeLoginItem } from "./loginItem.ts";
import { loginItemPath } from "./loginItemPlist.ts";

const baseDir = "/Users/theo/a&b/.banneret";
const program = `${baseDir}/runtime/versions/0.1.1308/t3`;
const plist = BootService.renderBootServicePlist(
  { program: [program, "__service-launcher"], baseDir, logPath: "/log", unitPath: "" },
  { homeDir: "/Users/theo", environmentPath: "/usr/bin" },
);

it("starts the launch agent through a file with the product's name", () => {
  const programArguments = /<key>ProgramArguments<\/key>\s*<array>(.*?)<\/array>/s.exec(plist)![1]!;
  assert.deepEqual(
    [...programArguments.matchAll(/<string>(.*?)<\/string>/g)].map((match) => match[1]),
    [
      loginItemPath(baseDir).replace("&", "&amp;"),
      program.replace("&", "&amp;"),
      "__service-launcher",
    ],
  );
  assert.equal(loginItemPath(baseDir).split("/").pop(), "Banneret Hub");
  assert.include(
    plist,
    "<key>AssociatedBundleIdentifiers</key>\n  <string>com.coreosg.banneret-hub</string>",
  );
});

it("still reads the runtime as the program the agent runs", () => {
  assert.equal(BootService.bootServiceProgramOf(plist), program);
  // A plist written before the script.
  assert.equal(
    BootService.bootServiceProgramOf(
      "<key>ProgramArguments</key>\n<array>\n<string>/h/runtime/versions/1.0.0/t3</string>\n</array>",
    ),
    "/h/runtime/versions/1.0.0/t3",
  );
});

it.layer(NodeServices.layer)("the login item script", (it) => {
  // Skipped on Windows: the item is a macOS shell script that needs Unix file modes to run.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "becomes the program it is given, in the same process",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "bn login item " });
        yield* writeLoginItem(fs, path, home);
        yield* writeLoginItem(fs, path, home);
        const script = loginItemPath(home);
        assert.equal((yield* fs.stat(script)).mode & 0o777, 0o755);
        assert.deepEqual(yield* fs.readDirectory(path.dirname(script)), ["Banneret Hub"]);
        const run = NodeChildProcess.spawnSync(
          script,
          ["/bin/sh", "-c", 'echo "$$ $1"', "sh", "two words"],
          { encoding: "utf8" },
        );
        assert.equal(run.stdout, `${run.pid} two words\n`);
      }),
  );

  it.effect("is missing its item only where launchd starts it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "bn login item " });
      assert.isFalse(yield* loginItemCurrent(fs, "launchd", home));
      assert.isTrue(yield* loginItemCurrent(fs, "systemd", home));
      yield* writeLoginItem(fs, path, home);
      assert.isTrue(yield* loginItemCurrent(fs, "launchd", home));
    }),
  );
});
