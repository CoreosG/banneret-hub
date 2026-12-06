// Banneret Hub: whether a WebSocket session belongs to a person at a device. Sessions the CLI issues
// (`t3 session issue`, the running server's own CLI) and MCP clients carry the `bot` device type, so an
// agent that can run a command never counts as the person. A failed read counts as no person.
import * as Effect from "effect/Effect";
import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";

export const isPersonSession = (
  session: Pick<EnvironmentAuth.AuthenticatedSession, "sessionId">,
  auth: Pick<EnvironmentAuth.EnvironmentAuth["Service"], "listClientSessions">,
) =>
  auth.listClientSessions(session.sessionId).pipe(
    Effect.map((rows) => {
      const current = rows.find((row) => row.current);
      return current !== undefined && current.client.deviceType !== "bot";
    }),
    Effect.orElseSucceed(() => false),
  );

/**
 * Whether an MCP client session is the person's own local CLI: the test that lets `t3 thread
 * cross-workspace` and `t3 thread scratch-owners` act for the person. A thread's agent, a linked
 * environment or a lesser grant is never that.
 */
export const isLocalCliPerson = (
  client:
    | {
        readonly localCli?: boolean | undefined;
        readonly linked?: boolean | undefined;
        readonly access: string;
      }
    | undefined,
) => client?.localCli === true && client.linked !== true && client.access === "full-access";

// The subjects the server gives sessions that come from a pairing: the desktop, a pairing link, the startup
// link and T3 Connect. The server sets them; a client cannot. Every other subject belongs to a path an
// agent can start (the CLI, MCP clients, peer links, the reusable dev token).
const PAIRED_SUBJECTS = new Set([
  "desktop-bootstrap",
  "one-time-token",
  "administrative-bootstrap",
  "cloud-connect",
]);

/**
 * A person's session, judged from facts the server set when it issued the session, never from the device
 * type a client says it is. Used where an agent answering as its person would do harm.
 */
export const isVerifiedPersonSession = (
  session: Pick<EnvironmentAuth.AuthenticatedSession, "sessionId">,
  auth: Pick<EnvironmentAuth.EnvironmentAuth["Service"], "listClientSessions">,
) =>
  auth.listClientSessions(session.sessionId).pipe(
    Effect.map((rows) => {
      const current = rows.find((row) => row.current);
      return current !== undefined && PAIRED_SUBJECTS.has(current.subject);
    }),
    Effect.orElseSucceed(() => false),
  );
