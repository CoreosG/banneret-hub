#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const root = NodePath.resolve(import.meta.dirname, "../..");
const testDirectory =
  /(?:^|\/)(?:\.repos|node_modules|tests?|__tests__|testdata|testkit|testing|testutils|__mocks__|__snapshots__|__fixtures__|fixtures|integration|e2e)\//i;
const testFile = /(?:^|[./-])(?:test|spec|bench|testkit|testutils|fixture)\./i;
const decoder = new TextDecoder("utf-8", { fatal: true });

function loadLiterals(file) {
  const tokens = decoder
    .decode(NodeFS.readFileSync(file))
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line && !line.startsWith("#"));
  if (tokens.length === 0) throw new Error("Empty literal list");
  return new Map(
    [...new Set(tokens)].map((token) => [token, new RegExp(`(?=${RegExp.escape(token)})`, "giu")]),
  );
}

function allowKey(path, token) {
  return JSON.stringify([path, token]);
}

function loadAllowances(file, literals) {
  const allowances = new Map();
  if (file === undefined) return allowances;

  const entries = JSON.parse(decoder.decode(NodeFS.readFileSync(file)));
  if (!Array.isArray(entries)) throw new Error("Expected an array of allowances");
  for (const entry of entries) {
    const { path, token, count } = entry ?? {};
    if (
      typeof path !== "string" ||
      !path ||
      typeof token !== "string" ||
      !literals.has(token.toLowerCase()) ||
      !Number.isSafeInteger(count) ||
      count <= 0
    ) {
      throw new Error("Invalid allowance");
    }
    const key = allowKey(path, token.toLowerCase());
    if (allowances.has(key)) throw new Error("Duplicate allowance");
    allowances.set(key, { path, remaining: count });
  }
  return allowances;
}

function sourceFiles() {
  const files = NodeChildProcess.execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "apps/",
      "packages/",
      "docs/banneret/",
    ],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 },
  );
  return new Set(
    files.split("\0").filter((file) => file && !testDirectory.test(file) && !testFile.test(file)),
  );
}

function sourceText(file) {
  const path = NodePath.join(root, file);
  if (!NodeFS.lstatSync(path, { throwIfNoEntry: false })?.isFile()) return "";
  const bytes = NodeFS.readFileSync(path);
  if (bytes.includes(0)) return "";
  try {
    return decoder.decode(bytes);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return "";
  }
}

function isBoundary(line, index) {
  const before = line[index - 1] ?? "";
  const after = line[index] ?? "";
  if (!/[A-Za-z0-9]/.test(before) || !/[A-Za-z0-9]/.test(after)) return true;
  return /[A-Z]/.test(after) && (/[a-z0-9]/.test(before) || /[a-z]/.test(line[index + 1] ?? ""));
}

function pathId(path) {
  return NodeCrypto.createHash("sha256").update(path).digest("hex");
}

function scan(literals, allowances) {
  let allowed = 0;
  let unexpected = 0;
  for (const file of sourceFiles()) {
    for (const [index, line] of sourceText(file).split(/\r?\n/).entries()) {
      for (const [token, pattern] of literals) {
        for (const { index: start } of line.matchAll(pattern)) {
          const end = start + token.length;
          if (
            (/[A-Za-z0-9]/.test(token[0]) && !isBoundary(line, start)) ||
            (/[A-Za-z0-9]/.test(token.at(-1)) && !isBoundary(line, end))
          ) {
            continue;
          }
          const allowance = allowances.get(allowKey(file, token));
          if (allowance && allowance.remaining > 0) {
            allowance.remaining--;
            allowed++;
            continue;
          }
          console.error(`unexpected match at path-sha256=${pathId(file)} line=${index + 1}`);
          unexpected++;
        }
      }
    }
  }

  let unused = 0;
  for (const { path, remaining } of allowances.values()) {
    if (remaining === 0) continue;
    console.error(`unused allowance at path-sha256=${pathId(path)} count=${remaining}`);
    unused += remaining;
  }

  console.log(`literal scan: ${unexpected} unexpected, ${allowed} allowed, ${unused} unused`);
  return unexpected || unused ? 1 : 0;
}

function main() {
  const listFile = process.env.BANNERET_LITERALS_FILE;
  if (listFile === undefined) {
    console.log("no literal list supplied");
    return 0;
  }

  let operation = "load BANNERET_LITERALS_FILE";
  try {
    const literals = loadLiterals(listFile);
    operation = "load BANNERET_LITERALS_ALLOW_FILE";
    const allowances = loadAllowances(process.env.BANNERET_LITERALS_ALLOW_FILE, literals);
    operation = "scan checkout";
    return scan(literals, allowances);
  } catch {
    // Node and Git errors can include the private input paths or contents.
    console.error(`literal scan could not ${operation}`);
    return 2;
  }
}

process.exitCode = main();
