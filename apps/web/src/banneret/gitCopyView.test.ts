import { MEMORY_SYNCED } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { gitCopyProblem, gitCopyState, repositoryName } from "./gitCopyView";

const URL = "https://git.example.com/me/notes.git";

describe("gitCopyState", () => {
  it("is empty until an address is saved, whatever the key says", () => {
    expect(gitCopyState("", { state: "on" })).toBe("empty");
  });

  it("follows the key this machine holds", () => {
    expect(gitCopyState(URL, { state: "off" })).toBe("plain");
    expect(gitCopyState(URL, { state: "on" })).toBe("encrypted");
    expect(gitCopyState(URL, { state: "locked" })).toBe("locked");
  });

  it("says copying stopped before anything about the key", () => {
    expect(gitCopyState(URL, { state: "on", stopped: "altered" })).toBe("altered");
    expect(gitCopyState(URL, { state: "locked", stopped: "missing" })).toBe("missing");
    expect(gitCopyState(URL, { state: "off", stopped: "newer" })).toBe("newer");
  });
});

describe("gitCopyProblem", () => {
  it("shows a failed sync under a working row, and nothing the row already says", () => {
    expect(gitCopyProblem("encrypted", "Git copy failed.")).toBe("Git copy failed.");
    expect(gitCopyProblem("plain", MEMORY_SYNCED)).toBe("");
    expect(gitCopyProblem("plain", "")).toBe("");
    expect(gitCopyProblem("locked", "This copy is encrypted.")).toBe("");
  });
});

describe("repositoryName", () => {
  it("drops the scheme, sign-in and .git", () => {
    expect(repositoryName(URL)).toBe("git.example.com/me/notes");
    expect(repositoryName("git@git.example.com:me/notes.git")).toBe("git.example.com/me/notes");
    expect(repositoryName("ssh://git@git.example.com:2222/me/notes")).toBe(
      "git.example.com:2222/me/notes",
    );
    expect(repositoryName("https://me:token@git.example.com/me/notes/")).toBe(
      "git.example.com/me/notes",
    );
  });
});
