import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { beforeClaudePrompt } from "./claudeRefresh.ts";

const tool = { type: "http" as const, url: "http://localhost/plugin", headers: {} };
const base = { local: { command: "fixture" } };

it.effect(
  "updates two existing chats independently, keeping personal servers and skipping unrelated edits",
  () =>
    Effect.gen(function* () {
      let revision = 0;
      let reads = 0;
      const plugins = {
        liveSolo: {
          initial: 0,
          revision: () => revision,
          read: Effect.sync(() => {
            reads++;
            return revision < 3 ? { notes: tool } : {};
          }),
        },
      };
      const sent: unknown[] = [];
      const make = () =>
        beforeClaudePrompt(plugins, base, async (servers) => {
          sent.push(servers);
          return { errors: {} };
        });
      const first = make(),
        second = make();
      yield* first();
      expect(reads).toBe(0);
      revision++;
      yield* first();
      yield* first();
      yield* second();
      expect(reads).toBe(2);
      revision++;
      yield* first();
      revision++;
      yield* first();
      expect(sent).toEqual([{ ...base, notes: tool }, { ...base, notes: tool }, base]);
    }),
);

it.effect(
  "reconciles a partially failed change even if the next edit restores the original list",
  () =>
    Effect.gen(function* () {
      let revision = 1;
      const sent: unknown[] = [];
      const run = beforeClaudePrompt(
        {
          pluginClaude: { notes: tool },
          liveSolo: {
            initial: 0,
            revision: () => revision,
            read: Effect.sync(() => (revision === 1 ? {} : { notes: tool })),
          },
        },
        { ...base, notes: tool },
        async (servers) => {
          sent.push(servers);
          return { errors: revision === 1 ? { notes: "unavailable" } : {} };
        },
      );
      yield* run();
      revision++;
      yield* run();
      yield* run();
      expect(sent).toEqual([base, { ...base, notes: tool }]);
    }),
);
