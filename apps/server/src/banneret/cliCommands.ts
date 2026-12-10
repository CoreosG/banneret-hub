import { deviceCommand } from "./deviceCli.ts";
import { jobCommand } from "./jobs/jobCli.ts";
import { linkedOrchestratorCommand } from "./linkedOrganizationCli.ts";

export const banneretCommands = [deviceCommand, jobCommand, linkedOrchestratorCommand] as const;
