// Banneret Hub: the route `t3 thread scratch-owners repair` calls, for the preview alone. The server stays the
// one writer of the ownership file, and a person repairs it in the app: this route applies nothing, for
// the CLI is not a person.
import { ScratchOwnersRepairInput, ScratchOwnersRepairResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { repairScratchOwners } from "./ScratchOwnership.ts";

export const SCRATCH_OWNERS_REPAIR_ROUTE = "/api/banneret/scratch-owners/repair";

const encodeResult = Schema.encodeSync(ScratchOwnersRepairResult);
const decodeInput = Schema.decodeUnknownEffect(ScratchOwnersRepairInput);
const noStore = { "cache-control": "private, no-store" };
const refuse = (status: number, message: string) =>
  HttpServerResponse.jsonUnsafe({ message }, { status, headers: noStore });

export const makeScratchOwnersRepairRoute = (listing?: Parameters<typeof repairScratchOwners>[1]) =>
  HttpRouter.add(
    "POST",
    SCRATCH_OWNERS_REPAIR_ROUTE,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const client = yield* auth.authenticateMcpClient(request).pipe(
        Effect.map((session) => ({ ...session, linked: session.peerLink })),
        Effect.option,
      );
      if (client._tag === "None") return refuse(401, "Sign in as the local CLI.");
      if (client.value.access !== "full-access" || client.value.linked === true)
        return refuse(403, "Only a full-access local client may read this.");
      const input = yield* request.json.pipe(Effect.flatMap(decodeInput), Effect.option);
      if (input._tag === "None") return refuse(400, "That request is not valid.");
      // A repair writes ownership: it is the person's, from the app, so a client of this route only previews.
      if (input.value.confirm !== undefined || input.value.assign !== undefined)
        return refuse(403, "Repair it in the app: only a person can change ownership.");
      return yield* repairScratchOwners(input.value, listing).pipe(
        Effect.map((result) =>
          HttpServerResponse.jsonUnsafe(encodeResult(result), { headers: noStore }),
        ),
        Effect.catchTags({
          ScratchOwnersRepairError: (error) => Effect.succeed(refuse(409, error.message)),
        }),
      );
    }),
  );

export const scratchOwnersRepairRoute = makeScratchOwnersRepairRoute();
