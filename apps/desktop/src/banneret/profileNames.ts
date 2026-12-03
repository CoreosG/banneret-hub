export const profileNames = (isDevelopment: boolean) => ({
  current: isDevelopment ? "banneret-hub-dev" : "banneret-hub",
  legacy: isDevelopment ? "Banneret Hub (Dev)" : "Banneret Hub (Alpha)",
  first: "banneret-hub-v1",
});
