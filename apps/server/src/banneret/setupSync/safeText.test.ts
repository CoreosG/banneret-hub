// What setup sync and the instructions merge take for a credential in a file's text.
import { describe, expect, it } from "vite-plus/test";

import { safeText } from "./adapters.ts";

describe("safeText", () => {
  it.each([
    "Keep the secret store private.",
    "Never print a token in logs.",
    "The project secret word is PAPAYA-TEST.",
    "Send the Authorization header only to our own server.",
    "Do not share your password with anyone.",
    "Read the token from $GITHUB_TOKEN.",
  ])("lets prose through: %s", (text) => {
    expect(safeText(text)).toBe(true);
  });

  it.each([
    "password hunter2",
    'password "hunter2"',
    "token is 1234abcd",
    "token=abc",
    "api_key: abc",
    "Authorization: Bearer abc",
    "ghp_abcdefghijklmnop",
    "sk-abcdefghijklmnop",
    "https://user:pass@example.com",
  ])("refuses a credential: %s", (text) => {
    expect(safeText(text)).toBe(false);
  });
});
