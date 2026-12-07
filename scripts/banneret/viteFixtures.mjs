export const withFixtures = (test) => ({
  ...test,
  setupFiles: ["./src/banneret/test/upstreamFixtures.setup.ts", ...[test.setupFiles ?? []].flat()],
});
