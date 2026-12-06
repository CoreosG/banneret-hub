import "vite-plus/test/config";
import { defineConfig } from "vite-plus";
import shared from "../../vite.config.ts";

// A bare `vp test run` here gets the shared test settings (60 s timeout), as the package script and CI do.
export default defineConfig({ resolve: shared.resolve, test: shared.test });
