export const BOOT_SERVICE_NAME = "t3code";
export const BOOT_SERVICE_LAUNCHD_LABEL = "com.t3tools.t3code.service";
export const taskName = (domain: string, userName: string) =>
  `${BOOT_SERVICE_NAME}-${domain}-${userName}`;
