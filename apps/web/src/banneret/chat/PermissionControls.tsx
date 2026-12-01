// Banneret Hub: the roles editor's permission controls, built from the permission catalog.
import type { PermissionKey, RoleDetail } from "@t3tools/contracts";
import { Input } from "../../components/ui/input";

type Permissions = RoleDetail["permissions"];
const types = new Set(["flag", "choice", "boards"]);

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
    if (entry.type === "choice")
      return (
        <>
          {entry.label}{" "}
          <select
            className="max-w-full"
            disabled={disabled}
            value={String(value ?? "")}
            onChange={(e) => set(entry.id, e.target.value || undefined)}
          >
            <option value="">Off</option>
            {entry.values?.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </>
      );
    const stored = typeof value === "object" ? value.join(", ") : String(value ?? "");
    return (
      <>
        {entry.label}
        <Input
          disabled={disabled}
          placeholder="all or comma-separated board IDs"
          value={boardText[entry.id] ?? stored}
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
            <label className="block has-disabled:opacity-64" key={entry.id}>
              {control(entry)}
            </label>
          ))}
        </fieldset>
      ))}
    </div>
  );
}
