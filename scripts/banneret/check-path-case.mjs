#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";

const paths = NodeChildProcess.execFileSync("git", ["ls-files", "--full-name", "-z", "--", ":/"], {
  encoding: "utf8",
  maxBuffer: 256 * 1024 * 1024,
});
const seen = new Map();

for (const path of paths.split("\0")) {
  if (!path) continue;
  const key = path.toLowerCase();
  const first = seen.get(key);
  if (first === undefined) {
    seen.set(key, path);
  } else if (first !== path) {
    console.error(
      `Tracked paths ${JSON.stringify(first)} and ${JSON.stringify(path)} differ only by case. Rename one.`,
    );
    process.exitCode = 1;
  }
}
