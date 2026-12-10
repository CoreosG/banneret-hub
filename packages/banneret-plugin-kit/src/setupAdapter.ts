import { z } from "zod";

/**
 * A local setup translation adapter (docs/banneret/plugins.md, Setup translation): a process on the
 * person's machine that proposes how one agent setup item reads in another provider's format. It gets
 * no file access; the Hub previews and applies whatever it proposes.
 */

/** The contract versions of an adapter manifest this build accepts. */
export const setupAdapterContract = { lowest: 1, highest: 1 } as const;

export const setupAdapterManifestSchema = z.object({
  source: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  description: z.string().min(1),
  // Translation only: an adapter is never also a tool source.
  capabilities: z.tuple([z.literal("setupTranslation")]),
  contractVersion: z.number().int().positive(),
  setupTranslation: z.object({
    provider: z.string().min(1),
    providerVersions: z.array(z.string().min(1)).min(1),
    /** The item kinds this adapter maps. The Hub sends and accepts no other. */
    items: z.array(z.enum(["skill", "prompt", "server", "hook"])).min(1),
    port: z.number().int().min(1024).max(65535),
  }),
});
