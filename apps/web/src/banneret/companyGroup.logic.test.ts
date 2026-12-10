import { describe, expect, it } from "vite-plus/test";

import { headerMark, listsRow } from "./companyGroup.logic";

const open = { collapsed: false, keepNew: false };
const closed = { collapsed: true, keepNew: false };
const closedKeepingNew = { collapsed: true, keepNew: true };

describe("Company group rows", () => {
  it("lists every row while open", () => {
    expect(listsRow(open, { active: false, marked: false })).toBe(true);
  });

  it("lists only the page you are on while closed", () => {
    expect(listsRow(closed, { active: true, marked: false })).toBe(true);
    expect(listsRow(closed, { active: false, marked: true })).toBe(false);
  });

  it("also keeps rows with a mark when the setting is on", () => {
    expect(listsRow(closedKeepingNew, { active: false, marked: true })).toBe(true);
    expect(listsRow(closedKeepingNew, { active: false, marked: false })).toBe(false);
    expect(listsRow(closedKeepingNew, { active: true, marked: false })).toBe(true);
  });
});

describe("Company header mark", () => {
  it("shows what needs you before unread chat", () => {
    expect(headerMark(closed, { needs: "2", unreadChat: true })).toEqual({ needs: "2" });
  });

  it("shows unread chat when nothing needs you", () => {
    expect(headerMark(closed, { needs: "0", unreadChat: true })).toBe("unread");
    expect(headerMark(closed, { needs: null, unreadChat: true })).toBe("unread");
    expect(headerMark(closed, { needs: null, unreadChat: false })).toBeNull();
  });

  it("has none while open, or while the listed rows carry the marks", () => {
    const signals = { needs: "2", unreadChat: true };
    expect(headerMark(open, signals)).toBeNull();
    expect(headerMark(closedKeepingNew, signals)).toBeNull();
  });
});
