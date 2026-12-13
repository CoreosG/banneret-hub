// Banneret Hub: when an unused note fades (docs/hub/prd/PRD-MEM-memory-parity.md, S37). A note not used
// for a set number of days reads as stale, and after a longer time as archived. The days are the machine's
// setting, `<state>/banneret/memory-fade.json`; skills have their own pair because they are used less often.
// oxlint-disable effecttsgo/node-builtin-import -- read beside the SQLite file, inside its synchronous open.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export interface NoteFade {
  readonly staleDays: number;
  readonly archiveDays: number;
  readonly skillStaleDays: number;
  readonly skillArchiveDays: number;
}

export const defaultNoteFade: NoteFade = {
  staleDays: 45,
  archiveDays: 90,
  skillStaleDays: 90,
  skillArchiveDays: 180,
};

const days = Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 36500 })));
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      staleDays: days,
      archiveDays: days,
      skillStaleDays: days,
      skillArchiveDays: days,
    }),
  ),
);

/** A pair that would archive a note before it is stale is not used: that pair keeps the shipped days. */
export function parseNoteFade(text: string): NoteFade {
  const set = Option.getOrUndefined(decode(text));
  const pair = (stale: number, archive: number, shipped: readonly [number, number]) =>
    stale < archive ? ([stale, archive] as const) : shipped;
  const [staleDays, archiveDays] = pair(
    set?.staleDays ?? defaultNoteFade.staleDays,
    set?.archiveDays ?? defaultNoteFade.archiveDays,
    [defaultNoteFade.staleDays, defaultNoteFade.archiveDays],
  );
  const [skillStaleDays, skillArchiveDays] = pair(
    set?.skillStaleDays ?? defaultNoteFade.skillStaleDays,
    set?.skillArchiveDays ?? defaultNoteFade.skillArchiveDays,
    [defaultNoteFade.skillStaleDays, defaultNoteFade.skillArchiveDays],
  );
  return { staleDays, archiveDays, skillStaleDays, skillArchiveDays };
}

/**
 * The machine's fade times for a note store in `<state>/banneret/memory/`. Read at each open, so every
 * reader of a store (screens, agents, copies) agrees and a change takes effect at once.
 */
export function noteFadeFor(storeFile: string): NoteFade {
  if (storeFile === ":memory:") return defaultNoteFade;
  const setting = NodePath.join(NodePath.dirname(NodePath.dirname(storeFile)), "memory-fade.json");
  try {
    return parseNoteFade(NodeFS.readFileSync(setting, "utf8"));
  } catch {
    return defaultNoteFade;
  }
}
