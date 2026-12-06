// Banneret Hub: a recipe's account list and its overrides (part K, R76 to R79). The list is the usage guard's
// accounts in the order a run may use them, each with a switch and "only while under N%". An override stands in
// for the list for one requester an auto rule names, with its own accounts and an optional daily cap.
import {
  AUTO_BUDGET_MAX_ENTRIES,
  type BudgetEntry,
  type BudgetOverride,
  type UsageGuardAccountView,
} from "@t3tools/contracts";
import { ArrowDownIcon, ArrowUpIcon, XIcon } from "lucide-react";

import { Button } from "../../components/ui/button";

export interface RequesterChoice {
  readonly requester: string;
  readonly label: string;
}

const field = "h-8 rounded-md border bg-background px-2 text-sm";

export function AccountList({
  label,
  accounts,
  entries,
  disabled,
  change,
}: {
  label: string;
  accounts: readonly UsageGuardAccountView[];
  entries: readonly BudgetEntry[];
  disabled: boolean;
  change: (next: readonly BudgetEntry[]) => void;
}) {
  const name = (key: string) => accounts.find((a) => a.accountKey === key)?.label ?? key;
  const unused = accounts.filter((a) => !entries.some((e) => e.accountKey === a.accountKey));
  const move = (index: number, by: -1 | 1) => {
    const next = [...entries];
    const [taken] = next.splice(index, 1);
    next.splice(index + by, 0, taken!);
    change(next);
  };
  const set = (index: number, patch: Partial<BudgetEntry>) =>
    change(entries.map((e, i) => (i === index ? { ...e, ...patch } : e)));
  return (
    <div className="grid gap-1.5" role="group" aria-label={label}>
      {entries.length === 0 && (
        <p className="text-xs text-muted-foreground">
          No list: a run uses this agent's own model and account, within the usage guard.
        </p>
      )}
      <ol className="grid gap-1.5">
        {entries.map((entry, index) => (
          <li key={entry.accountKey} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-24 flex-1 break-all font-medium">{name(entry.accountKey)}</span>
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                aria-label={`Use ${name(entry.accountKey)}`}
                checked={entry.on}
                disabled={disabled}
                onChange={(e) => set(index, { on: e.target.checked })}
              />
              On
            </label>
            <label className="flex items-center gap-1 text-xs">
              only while under
              <input
                type="number"
                aria-label={`Limit for ${name(entry.accountKey)}`}
                min={0}
                max={100}
                value={entry.underPercent ?? ""}
                disabled={disabled}
                placeholder="any"
                onChange={(e) => {
                  const { underPercent: _drop, ...rest } = entry;
                  const raw = e.target.value;
                  change(
                    entries.map((x, i) =>
                      i === index
                        ? raw === ""
                          ? rest
                          : { ...rest, underPercent: Math.max(0, Math.min(100, Number(raw))) }
                        : x,
                    ),
                  );
                }}
                className={"w-16 " + field}
              />
              %
            </label>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={`Move ${name(entry.accountKey)} up`}
              disabled={disabled || index === 0}
              onClick={() => move(index, -1)}
            >
              <ArrowUpIcon aria-hidden />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={`Move ${name(entry.accountKey)} down`}
              disabled={disabled || index === entries.length - 1}
              onClick={() => move(index, 1)}
            >
              <ArrowDownIcon aria-hidden />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={`Remove ${name(entry.accountKey)}`}
              disabled={disabled}
              onClick={() => change(entries.filter((_, i) => i !== index))}
            >
              <XIcon aria-hidden />
            </Button>
          </li>
        ))}
      </ol>
      {unused.length > 0 && entries.length < AUTO_BUDGET_MAX_ENTRIES && (
        <select
          aria-label={`Add an account to ${label}`}
          value=""
          disabled={disabled}
          onChange={(e) =>
            e.target.value && change([...entries, { accountKey: e.target.value, on: true }])
          }
          className={field}
        >
          <option value="">Add an account…</option>
          {unused.map((a) => (
            <option key={a.accountKey} value={a.accountKey}>
              {a.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export function OverrideList({
  accounts,
  requesters,
  overrides,
  disabled,
  change,
}: {
  accounts: readonly UsageGuardAccountView[];
  /** The requesters an auto rule names; an override can be made for one of them. */
  requesters: readonly RequesterChoice[];
  overrides: readonly BudgetOverride[];
  disabled: boolean;
  change: (next: readonly BudgetOverride[]) => void;
}) {
  const label = (key: string) => requesters.find((r) => r.requester === key)?.label ?? key;
  const free = requesters.filter((r) => !overrides.some((o) => o.requester === r.requester));
  return (
    <div className="grid gap-2">
      {overrides.map((override, index) => (
        <section
          key={override.requester}
          className="grid gap-1.5 rounded-md border p-2"
          aria-label={`Override for ${label(override.requester)}`}
        >
          <header className="flex items-center gap-2 text-sm font-medium">
            <span className="flex-1">For {label(override.requester)}</span>
            <label className="flex items-center gap-1 text-xs font-normal">
              daily cap
              <input
                type="number"
                aria-label={`Daily cap for ${label(override.requester)}`}
                min={1}
                max={1000}
                value={override.dailyCap ?? ""}
                disabled={disabled}
                placeholder="none"
                onChange={(e) => {
                  const { dailyCap: _drop, ...rest } = override;
                  const raw = e.target.value;
                  change(
                    overrides.map((o, i) =>
                      i === index
                        ? raw === ""
                          ? rest
                          : { ...rest, dailyCap: Math.max(1, Math.min(1000, Number(raw))) }
                        : o,
                    ),
                  );
                }}
                className={"w-20 " + field}
              />
            </label>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={`Remove the override for ${label(override.requester)}`}
              disabled={disabled}
              onClick={() => change(overrides.filter((_, i) => i !== index))}
            >
              <XIcon aria-hidden />
            </Button>
          </header>
          <AccountList
            label={`Accounts for ${label(override.requester)}`}
            accounts={accounts}
            entries={override.accounts}
            disabled={disabled}
            change={(next) =>
              change(overrides.map((o, i) => (i === index ? { ...o, accounts: next } : o)))
            }
          />
        </section>
      ))}
      {free.length > 0 && (
        <select
          aria-label="Add an override for a requester"
          value=""
          disabled={disabled}
          onChange={(e) =>
            e.target.value && change([...overrides, { requester: e.target.value, accounts: [] }])
          }
          className={field}
        >
          <option value="">Add an override for…</option>
          {free.map((r) => (
            <option key={r.requester} value={r.requester}>
              {r.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
