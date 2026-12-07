// @effect-diagnostics nodeBuiltinImport:off -- Preload for the isolated personal-host fixture.
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const home = process.env.HOME;
const fixtureRoot = NodePath.join(NodeOS.tmpdir(), "banneret-hub-regression", "home");
if (home !== fixtureRoot + "-personal-sandbox-host") {
  throw new Error("The personal sandbox must use its temporary home.");
}

const userInfo = NodeOS.userInfo;
NodeOS.default.userInfo = () => ({ ...userInfo(), homedir: home });
NodeModule.syncBuiltinESMExports();
