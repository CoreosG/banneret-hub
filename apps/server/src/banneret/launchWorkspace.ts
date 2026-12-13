import * as Context from "effect/Context";

export const LaunchWorkspace = Context.Reference<string | null | undefined>(
  "Banneret/ScratchLaunchWorkspace",
  {
    defaultValue: () => undefined,
  },
);
