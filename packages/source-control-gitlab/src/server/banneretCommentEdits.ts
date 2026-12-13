// Banneret Hub: GitLab note creation and edit times for the lease fold, read by
// apps/server/src/banneret/lease/CommentEdits.ts. GraphQL `lastEditedAt`, not REST `updated_at`
// (which moves with any change to the note); any value reads as an edit, so a doubt never lets an
// edited `claim:` count. Reads through `glab` on the note's host with the person's own login there.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as GitLabCli from "./GitLabCli.ts";

const REPOSITORY = /^[\w.-]+(?:\/[\w.-]+)+$/;
const NOTE_ID = /^[1-9]\d{0,19}$/;
/** Notes per GraphQL request; each is one aliased field of the query. */
const BATCH = 50;

class BanneretCommentEditsError extends Schema.TaggedError<BanneretCommentEditsError>()(
  "BanneretCommentEditsError",
  { message: Schema.String },
) {}

const NoteTimes = Schema.NullOr(
  Schema.Struct({ createdAt: Schema.String, lastEditedAt: Schema.NullOr(Schema.String) }),
);
const decodeResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Record(Schema.String, NoteTimes),
      errors: Schema.optional(Schema.Array(Schema.Unknown)),
    }),
  ),
);
const encodeBody = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const query = (count: number) => {
  const names = Array.from({ length: count }, (_, index) => `n${index}`);
  return `query(${names.map((name) => `$${name}: NoteID!`).join(", ")}) { ${names
    .map((name) => `${name}: note(id: $${name}) { createdAt lastEditedAt }`)
    .join(" ")} }`;
};

export const make = Effect.gen(function* () {
  const gitlab = yield* GitLabCli.GitLabCli;
  /**
   * Note id to its `createdAt` and, when its text was edited, `lastEditedAt` as `updatedAt`. A note GitLab
   * no longer shows is left out. Any other failure, an older GitLab without `lastEditedAt` included, fails.
   */
  return Effect.fn("GitLabDriver.banneretCommentEdits")(function* (input: {
    readonly host: string;
    readonly repository: string;
    readonly commentIds: ReadonlyArray<string>;
  }) {
    if (
      !REPOSITORY.test(input.repository) ||
      input.repository.split("/").some((segment) => segment === "." || segment === "..") ||
      input.commentIds.some((id) => !NOTE_ID.test(id))
    ) {
      return yield* new BanneretCommentEditsError({
        message: "A note was named that GitLab cannot address.",
      });
    }
    const times = new Map<
      string,
      { readonly createdAt: string; readonly updatedAt: string; readonly edited: boolean }
    >();
    for (let start = 0; start < input.commentIds.length; start += BATCH) {
      const ids = input.commentIds.slice(start, start + BATCH);
      const result = yield* gitlab
        .execute({
          cwd: "/",
          host: input.host,
          args: [
            "api",
            "graphql",
            "--method",
            "POST",
            "--input",
            "-",
            "--header",
            "Content-Type: application/json",
          ],
          stdin: encodeBody({
            query: query(ids.length),
            variables: Object.fromEntries(
              ids.map((id, index) => [`n${index}`, `gid://gitlab/Note/${id}`]),
            ),
          }),
        })
        .pipe(
          Effect.mapError(
            // oxlint-disable-next-line t3code/require-error-cause -- Keep the underlying failure out of the public error sent to the client.
            () => new BanneretCommentEditsError({ message: "GitLab refused the note read." }),
          ),
        );
      const response = yield* decodeResponse(result.stdout.trim()).pipe(
        Effect.mapError(
          // oxlint-disable-next-line t3code/require-error-cause -- Keep the underlying failure out of the public error sent to the client.
          () => new BanneretCommentEditsError({ message: "GitLab returned unreadable notes." }),
        ),
      );
      if (response.errors !== undefined && response.errors.length > 0) {
        return yield* new BanneretCommentEditsError({ message: "GitLab refused the note read." });
      }
      ids.forEach((id, index) => {
        const note = response.data[`n${index}`];
        if (note === null || note === undefined) return;
        times.set(id, {
          createdAt: note.createdAt,
          updatedAt: note.lastEditedAt ?? note.createdAt,
          edited: note.lastEditedAt !== null,
        });
      });
    }
    return times;
  });
});
