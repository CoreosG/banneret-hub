// Banneret Hub: what the sidebar's Company group lists and marks, open or closed. Pure rules.

export interface CompanyGroupState {
  readonly collapsed: boolean;
  /** The device setting "Keep new items visible when collapsed". */
  readonly keepNew: boolean;
}

/** Open, every row. Closed, the page you are on and, with the setting on, the rows with a mark. */
export const listsRow = (
  group: CompanyGroupState,
  row: { readonly active: boolean; readonly marked: boolean },
) => !group.collapsed || row.active || (group.keepNew && row.marked);

/** The Needs you figure when something waits. It is absent or "0" when nothing does. */
export const waitingFigure = (figure: string | null) => (figure === "0" ? null : figure);

export type HeaderMark = { readonly needs: string } | "unread" | null;

/** The one mark of a closed header. With the setting on, the listed rows carry the marks instead. */
export function headerMark(
  group: CompanyGroupState,
  signals: { readonly needs: string | null; readonly unreadChat: boolean },
): HeaderMark {
  if (!group.collapsed || group.keepNew) return null;
  const needs = waitingFigure(signals.needs);
  if (needs !== null) return { needs };
  return signals.unreadChat ? "unread" : null;
}
