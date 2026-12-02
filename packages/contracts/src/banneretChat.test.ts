import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import example from "../../../docs/banneret/relay-v1/examples/chat-system-lines.json" with { type: "json" };
import {
  ChatAction,
  ChatMessage,
  ChatMessages,
  chatSearchFits,
  NamedRolePermissions,
  RoleAction,
  RolesResponse,
  trimChatSearch,
} from "./banneretChat.ts";

const decode = Schema.decodeUnknownSync(ChatMessages);
const decodeLine = Schema.decodeUnknownSync(ChatMessage);
const decodeRoles = Schema.decodeSync(RolesResponse);
const decodeNamedRolePermissions = Schema.decodeUnknownSync(NamedRolePermissions);
const roleWire = Schema.toCodecJson(RoleAction);
const encodeRoleAction = Schema.encodeSync(roleWire);
const decodeRoleAction = Schema.decodeUnknownSync(roleWire);

it("keeps every system line's detail, for a person and for an agent", () => {
  expect(decode(example)).toEqual(example);
});

it("reads a line without detail, as a relay without it sends it", () => {
  const { detail: _detail, ...line } = example.items[1]!;
  expect(decodeLine(line)).toEqual(line);
});

it("reads a state it does not know yet", () => {
  const line = { ...example.items[1]!, detail: { state: "parked" } };
  expect(decodeLine(line).detail).toEqual({ state: "parked" });
});

it("counts a search in UTF-8 bytes and in terms, repeats included", () => {
  const terms = (count: number) => Array(count).fill("a").join(" ");
  expect(chatSearchFits(terms(16))).toBe(true);
  expect(chatSearchFits(terms(17))).toBe(false);
  expect(chatSearchFits("é".repeat(128))).toBe(true);
  expect(chatSearchFits("é".repeat(128) + "a")).toBe(false);
  // The relay splits at U+0085 too.
  expect(chatSearchFits(Array(17).fill("a").join("\u0085"))).toBe(false);
});

it("trims a search to whole terms from the start", () => {
  const filters = "kind:ask after:2026-11-28";
  expect(trimChatSearch(filters + " " + "word".repeat(80) + " next")).toBe(filters);
  expect(trimChatSearch(Array.from({ length: 20 }, (_, i) => "w" + i).join("  "))).toBe(
    Array.from({ length: 16 }, (_, i) => "w" + i).join(" "),
  );
  expect(trimChatSearch(filters)).toBe(filters);
});

it("reads a role value it does not know, and carries it back in a save", () => {
  const role = {
    name: "Helper",
    forOutside: false,
    permissions: { "later.limit": 5, "later.rules": { max: 3, boards: ["platform"] } },
  };
  const listed = decodeRoles({
    items: [{ ...role, id: "helper", memberCount: 0 }],
  });
  expect(listed.items[0]!.permissions).toEqual(role.permissions);
  // The save crosses the Hub's own WebSocket as JSON before the relay sees it.
  const save = { op: "save" as const, id: "helper", role };
  const sent = JSON.stringify(encodeRoleAction(save));
  expect(decodeRoleAction(JSON.parse(sent))).toEqual(save);
});

it("round-trips optional named permission flags in role actions and reads", () => {
  const permissions = Object.fromEntries(
    Object.keys(NamedRolePermissions.fields).map((key) => [key, true]),
  );
  expect(decodeNamedRolePermissions(permissions)).toEqual(permissions);
  expect(decodeNamedRolePermissions({})).toEqual({});
  expect(() => decodeNamedRolePermissions({ "pool.manage": false })).toThrow();
  const role = { name: "Delegated", forOutside: false, permissions };
  const save = { op: "save" as const, id: "delegated", role };
  expect(decodeRoleAction(JSON.parse(JSON.stringify(encodeRoleAction(save))))).toEqual(save);
  const items = [{ ...role, id: save.id, memberCount: 0 }];
  expect(decodeRoles({ items })).toEqual({ items });
});

it("carries a scoped policy edit across the Hub RPC as JSON", () => {
  const codec = Schema.toCodecJson(ChatAction);
  const action = {
    kind: "setDmSettings",
    settings: { agentAskPolicyEdit: { kind: "limits", usageWindowBelowPercent: null } },
  } as const;
  const wire = JSON.stringify(Schema.encodeSync(codec)(action));
  expect(Schema.decodeUnknownSync(codec)(JSON.parse(wire))).toEqual(action);
  expect(() =>
    Schema.decodeSync(codec)({
      kind: "setDmSettings",
      settings: { agentAskPolicyEdit: { kind: "limits" } },
    }),
  ).toThrow();
});
