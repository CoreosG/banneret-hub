export const banneretLocalHosts = {
  configEnv: "GLAB_CONFIG_DIR",
  directory: "glab-cli",
  windowsConfigEnv: "LOCALAPPDATA",
  legacyFirst: true,
  filename: "config.yml",
  hostsKey: "hosts",
  tokenKey: "token",
} as const;
