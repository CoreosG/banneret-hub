import { deviceCommand } from "./deviceCli.ts";
import { linkedOrchestratorCommand } from "./linkedOrganizationCli.ts";

export const banneretCommands = [deviceCommand, linkedOrchestratorCommand] as const;
