# Stock mobile v0.1.13 decoder

`codec.mjs.gz` bundles the stock `OrchestrationV2ConversationMessageJson` decoder from
T3 Code v0.1.13 (`bc0f04da94f64b5e487c598761a43b4cf06b2ac9`) and Effect 4.1.5. The test
loads this fixture without network access or the current contracts package.

SHA-256 `dd65ae7d68937a30e01ceff6775efd5ef6a1e36af1b98da558107f97262338e8`.

To regenerate, extract `packages/contracts/src` from the pinned T3 Code commit and install
Effect 4.1.5 in the directory containing the extracted `packages` folder. Add this entry file
beside `packages` and bundle it with esbuild 0.28.2.

```ts
import { decodeUnknownSync } from "effect/Schema";
import { OrchestrationV2ConversationMessageJson } from "./packages/contracts/src/orchestrationV2.ts";

export const decodeStockMessage = decodeUnknownSync(OrchestrationV2ConversationMessageJson);
```

```sh
esbuild decode.mts --bundle --platform=node --format=esm --keep-names --minify-syntax --legal-comments=inline --outfile=codec.mjs
gzip -n -c codec.mjs > codec.mjs.gz
```
