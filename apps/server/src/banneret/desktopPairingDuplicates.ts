import type { AuthClientSession } from "@t3tools/contracts";

const loopback = (ip: string | undefined) =>
  ip === "127.0.0.1" || ip === "::ffff:127.0.0.1" || ip === "::1";

const legacyDesktopAttach = (row: AuthClientSession) =>
  row.subject === "one-time-token" &&
  row.method === "bearer-access-token" &&
  row.client.label === "Desktop app on this computer" &&
  row.client.deviceType !== "bot" &&
  loopback(row.client.ipAddress);

export function desktopPairingDuplicates(
  rows: ReadonlyArray<AuthClientSession>,
  confirmed: ReadonlySet<string>,
  current?: string,
  challenge?: string,
) {
  const local = rows.filter(legacyDesktopAttach);
  // Legacy attach rows have no installation identifier. Only a newer trusted desktop
  // bootstrap or another local attach can make one eligible for removal.
  const latest = rows.reduce((time, row) => {
    const desktopRoot = row.subject === "desktop-bootstrap" && row.client.deviceType !== "bot";
    return desktopRoot ? Math.max(time, row.issuedAt.epochMilliseconds) : time;
  }, -Infinity);
  const newest = local.reduce<AuthClientSession | undefined>(
    (known, row) =>
      !known || row.issuedAt.epochMilliseconds >= known.issuedAt.epochMilliseconds ? row : known,
    undefined,
  );
  return local.filter(
    (row) =>
      (row !== newest || latest >= row.issuedAt.epochMilliseconds) &&
      !row.connected &&
      row.sessionId !== current &&
      row.sessionId !== challenge &&
      !confirmed.has(row.sessionId),
  );
}
