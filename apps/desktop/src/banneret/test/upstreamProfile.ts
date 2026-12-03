export const profileNames = (isDevelopment: boolean) => ({
  current: isDevelopment ? "t3code-dev" : "t3code-v2",
  legacy: isDevelopment ? "T3 Code (Dev)" : "T3 Code (Alpha)",
  first: "t3code",
});
