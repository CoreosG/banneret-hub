// Apart from the schema so the resolver loads no validator: the Hub server cannot load zod.
export const instructionLevels = ["managed", "user", "project", "subdirectory"] as const;
