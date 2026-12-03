import * as Effect from "effect/Effect";
import * as CommentEdits from "./banneretCommentEdits.ts";
import * as Projects from "./banneretProjects.ts";

export const make = Effect.all({ commentEdits: CommentEdits.make, projects: Projects.make });
