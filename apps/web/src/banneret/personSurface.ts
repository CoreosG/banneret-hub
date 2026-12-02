// Banneret Hub: the Team page's person tab. It carries the person's name, so the tab can be titled
// before any team file is read.

export interface PersonSurface {
  readonly id: `person:${string}`;
  readonly kind: "person";
  /** The environment that joined the relay and reads the team. */
  readonly environmentId: string;
  /** The relay the person belongs to: a machine can join several companies. */
  readonly relayOrigin: string;
  readonly personId: string;
  readonly name: string;
}

export function personSurface(
  where: { readonly environmentId: string; readonly relayOrigin: string },
  person: { readonly id: string; readonly name: string },
): PersonSurface {
  return {
    id: `person:${encodeURIComponent(where.environmentId)}:${encodeURIComponent(where.relayOrigin)}:${encodeURIComponent(person.id)}`,
    kind: "person",
    environmentId: where.environmentId,
    relayOrigin: where.relayOrigin,
    personId: person.id,
    name: person.name,
  };
}

const isName = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

/**
 * The surface rebuilt from a saved copy, or null when it is not a person surface. Saved panels pass
 * registered kinds through unchecked, so the panel checks before it reads.
 */
export function decodePersonSurface(surface: unknown): PersonSurface | null {
  if (typeof surface !== "object" || surface === null) return null;
  const { environmentId, relayOrigin, personId, name } = surface as Record<string, unknown>;
  if (!isName(environmentId) || !isName(relayOrigin) || !isName(personId) || !isName(name))
    return null;
  return personSurface({ environmentId, relayOrigin }, { id: personId, name });
}

/** The tab's title: the person's name, or "Person" for a saved copy that is not one. */
export const personTabTitle = (surface: unknown) => decodePersonSurface(surface)?.name ?? "Person";
