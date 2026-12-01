// Banneret Hub: the roles editor's permission controls, built from the permission catalog.
import type { PermissionKey, RoleDetail } from "@t3tools/contracts";
import { Fragment } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";

type Permissions = RoleDetail["permissions"];
const types = new Set(["flag", "choice", "boards"]);
/** The select value for a stored choice the catalog does not list. */
const UNLISTED = " not-in-list";
const raw = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
const isBoardList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((id) => typeof id === "string");

/** What a save sends: the stored permissions, with each typed board list read as ids. */
export function permissionValues(
  permissions: Permissions,
  boardText: Readonly<Record<string, string>>,
): Permissions {
  const values = { ...permissions };
  for (const [key, text] of Object.entries(boardText)) {
    const typed = text.trim();
    if (!typed) delete values[key];
    else
      values[key] =
        typed === "all"
          ? typed
          : typed
              .split(",")
              .map((id) => id.trim())
              .filter(Boolean);
  }
  return values;
}

export function PermissionControls({
  catalog,
  outside,
  permissions,
  boardText,
  set,
  setBoards,
}: {
  catalog: readonly PermissionKey[];
  outside: boolean;
  permissions: Permissions;
  boardText: Readonly<Record<string, string>>;
  set: (key: string, value: true | string | undefined) => void;
  setBoards: (key: string, text: string) => void;
}) {
  const groups = new Map<string, PermissionKey[]>();
  for (const entry of catalog) {
    if (!types.has(entry.type)) continue;
    const group = groups.get(entry.group);
    if (group) group.push(entry);
    else groups.set(entry.group, [entry]);
  }
  // A board value this Hub cannot read stays as stored until the person replaces it.
  const unreadable = ({ id, type }: PermissionKey) => {
    const value = permissions[id];
    return (
      type === "boards" &&
      boardText[id] === undefined &&
      value !== undefined &&
      value !== "all" &&
      !isBoardList(value)
    );
  };
  function control(entry: PermissionKey) {
    const disabled = outside && !entry.outsideAllowed;
    const value = permissions[entry.id];
    if (entry.type === "flag")
      return (
        <>
          <input
            type="checkbox"
            disabled={disabled}
            checked={value === true}
            onChange={(e) => set(entry.id, e.target.checked ? true : undefined)}
          />{" "}
          {entry.label}
        </>
      );
    if (entry.type === "choice") {
      const listed = entry.values?.find((choice) => choice.value === value)?.value;
      const unlisted = value !== undefined && listed === undefined;
      return (
        <>
          {entry.label}{" "}
          <select
            className="max-w-full"
            disabled={disabled}
            value={unlisted ? UNLISTED : (listed ?? "")}
            onChange={(e) => set(entry.id, e.target.value || undefined)}
          >
            <option value="">Off</option>
            {entry.values?.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
            {unlisted && <option value={UNLISTED}>{raw(value)} (not in list)</option>}
          </select>
        </>
      );
    }
    const stored = isBoardList(value) ? value.join(", ") : value === "all" ? value : "";
    const asStored = unreadable(entry);
    return (
      <>
        {entry.label}
        <Input
          disabled={disabled}
          readOnly={asStored}
          placeholder="all or comma-separated board IDs"
          value={asStored ? raw(value) + " (not a board list)" : (boardText[entry.id] ?? stored)}
          onChange={(e) => setBoards(entry.id, e.target.value)}
        />
      </>
    );
  }
  return (
    // Columns follow the card's own width; a fieldset needs min-w-0 to shrink with it.
    <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] [&>fieldset]:min-w-0">
      {[...groups].map(([group, entries]) => (
        <fieldset key={group}>
          <legend className="font-semibold">{group}</legend>
          {entries.map((entry) => (
            <Fragment key={entry.id}>
              <label className="block has-disabled:opacity-64">{control(entry)}</label>
              {unreadable(entry) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={outside && !entry.outsideAllowed}
                  aria-label={"Replace " + entry.label}
                  onClick={() => setBoards(entry.id, "")}
                >
                  Replace
                </Button>
              )}
            </Fragment>
          ))}
        </fieldset>
      ))}
    </div>
  );
}
