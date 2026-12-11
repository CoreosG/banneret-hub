import type { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { GrantAuthority } from "./grantAuthority.ts";

export const testProof = { deviceKey: "test-device", signature: "test-signature" };
const testChallenge = { authority: "test-authority", revision: 0 };
export const testAuthority = Layer.succeed(GrantAuthority, {
  configured: true,
  challenge: (_target, revocationId) =>
    Effect.succeed({ ...testChallenge, canRestore: revocationId !== undefined }),
  verify: () => Effect.succeed(true),
  apply: () => Effect.succeed(true),
  revoke: ({ grant }) => Effect.succeed({ removed: grant !== undefined }),
  recorded: () => Effect.succeed(true),
});
export const seededGrant = (threadId: ThreadId, linkId?: string) => ({
  proof: testProof,
  approval: {
    ...testChallenge,
    id: "seeded",
    action: "grant" as const,
    threadId,
    linkId: linkId ?? null,
    expiresAt: 0,
  },
});
