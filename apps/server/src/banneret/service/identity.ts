export const BOOT_SERVICE_NAME = "banneret-hub";
/** The Windows scheduled task for one user on one domain. */
export const taskName = (domain: string, userName: string) =>
  `${BOOT_SERVICE_NAME}-${domain}-${userName}`;
// The suffix gives the launch agent a different identifier from the desktop app.
export const BOOT_SERVICE_LAUNCHD_LABEL = "com.coreosg.banneret-hub.service";
