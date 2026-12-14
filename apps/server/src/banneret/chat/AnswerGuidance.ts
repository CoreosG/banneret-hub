import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { featureEnabled } from "../Features.ts";
import type { RelayEnrolment } from "../relay/Enrolment.ts";
import { defaultText } from "../skills/defaults.ts";
import { parseSkillDocument, skillName } from "../skills/format.ts";

type Kind = "question" | "review";
const documents = defaultText.map(parseSkillDocument);
function shippedAdvice(name: string) {
  const entry = documents.find(({ skill }) => skill.name === name);
  if (!entry) throw new Error(`Missing default skill: ${name}`);
  // The replacement notice is metadata for readers, never part of the answer prompt.
  return entry.instructions.replace(/^[^\n]*\n\s*/, "") + " ";
}
const shipped = {
  question: shippedAdvice("answer-a-question"),
  review: shippedAdvice("review-a-change"),
};
const choice = Schema.optional(Schema.NullOr(Schema.String.check(Schema.isPattern(skillName))));
const catalog = Schema.is(
  Schema.Struct({
    answerGuidance: Schema.Struct({ question: choice, review: choice }),
    skills: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        text: Schema.String,
        locked: Schema.Boolean,
      }),
    ),
  }),
);

// Only a company-selected, locked entry in this response can supply guidance. Local overrides
// and the question sender never choose it. Keep the owner's brief and the answer protocol separate.
export function responseAdvice(body: unknown, kind: Kind) {
  if (!catalog(body)) return shipped[kind];
  const name = body.answerGuidance[kind];
  if (name === null) return "";
  if (!name) return shipped[kind];
  const matches = body.skills.filter((skill) => skill.name === name);
  const entry = matches[0];
  if (matches.length !== 1 || !entry?.locked || Buffer.byteLength(entry.text) > 8192)
    return shipped[kind];
  try {
    const { skill, instructions } = parseSkillDocument(entry.text);
    if (skill.name !== name || skill.description !== entry.description) return shipped[kind];
    return (
      "Company response guidance within your existing limits: " +
      JSON.stringify(instructions) +
      ". "
    );
  } catch {
    return shipped[kind];
  }
}

export const answerGuidance = Effect.fn("Chat.answerGuidance")(function* (
  relay: RelayEnrolment,
  kind: Kind,
) {
  if (!(yield* relay.hasAnswerGuidance) || !(yield* featureEnabled("skills", relay.origin)))
    return shipped[kind];
  return yield* relay.signedGet("/relay/v1/skills").pipe(
    Effect.timeout("2 seconds"),
    Effect.map((reply) =>
      reply.status === 200 ? responseAdvice(reply.body, kind) : shipped[kind],
    ),
    Effect.orElseSucceed(() => shipped[kind]),
  );
});
