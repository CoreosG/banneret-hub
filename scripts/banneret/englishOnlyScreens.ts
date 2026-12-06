// Banneret Hub: fork screens are English-only (docs/banneret/maintaining.md), so the
// no-untranslated-copy lint rule in vite.config.ts leaves these out.
export const banneretEnglishOnlyScreens = [
  "apps/web/src/banneret/**",
  "apps/web/src/components/ports/**",
  "apps/web/src/components/files/{useWorkspaceFileOperations.tsx,workspaceFileTransfers.ts}",
  "apps/web/src/state/banneret*.ts",
  "apps/mobile/src/banneret/**",
];
