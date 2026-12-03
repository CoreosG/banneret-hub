import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Redactable from "effect/Redactable";
import { CurrentLogAnnotations, CurrentLogSpans } from "effect/References";
import { LocalSecretPolicy, REDACTED, redactSecretText } from "./localSecretPolicy.ts";

type Mask = (text: string) => string;

function makeLogValueRedactor(mask: Mask) {
  const ancestors = new WeakSet<object>();

  function redactCause(cause: Cause.Cause<unknown>): Cause.Cause<unknown> {
    return Cause.fromReasons(
      cause.reasons.map((reason) => {
        if (Cause.isFailReason(reason)) return Cause.makeFailReason(redact(reason.error));
        if (Cause.isDieReason(reason)) return Cause.makeDieReason(redact(reason.defect));
        return reason;
      }),
    );
  }

  function redact(node: unknown): unknown {
    if (typeof node === "string") return mask(node);
    if (typeof node === "function" || typeof node === "symbol") return mask(String(node));
    if (node === null || typeof node !== "object") return node;
    if (ancestors.has(node)) return "[Circular]";

    ancestors.add(node);
    try {
      if (Redactable.isRedactable(node)) return redact(Redactable.getRedacted(node));
      if (Cause.isCause(node)) return redactCause(node);
      if (node instanceof URL || node instanceof Date || node instanceof RegExp) {
        return mask(String(node));
      }
      if (Array.isArray(node)) return node.map(redact);
      if (node instanceof Map)
        return new Map([...node].map(([key, value]) => [redact(key), redact(value)]));
      if (node instanceof Set) return new Set([...node].map(redact));

      const descriptors = Object.getOwnPropertyDescriptors(node);
      const fields = Object.fromEntries(
        Object.entries(descriptors).flatMap(([key, descriptor]) =>
          descriptor.enumerable && "value" in descriptor
            ? [[mask(key), redact(descriptor.value)]]
            : [],
        ),
      );
      if (!(node instanceof Error)) return fields;

      const error = new Error(mask(node.message));
      error.name = mask(node.name);
      if (node.stack !== undefined) error.stack = mask(node.stack);
      if (descriptors.cause && "value" in descriptors.cause)
        error.cause = redact(descriptors.cause.value);
      // Own fields may be significant to structured output. Avoid setters when copying them.
      return Object.defineProperties(error, Object.getOwnPropertyDescriptors(fields));
    } finally {
      ancestors.delete(node);
    }
  }

  return { redact, redactCause };
}

type LogSink = Logger.Logger<unknown, unknown>;

const makeServerLogRedactor = Effect.fnUntraced(function* <E, R>(
  sinks: readonly (LogSink | Effect.Effect<LogSink, E, R>)[],
) {
  const secrets = yield* LocalSecretPolicy;
  const loggers = yield* Effect.forEach(sinks, (sink) =>
    Logger.isLogger(sink) ? Effect.succeed(sink) : sink,
  );
  return Logger.make((options) => {
    const scanners = secrets.scanners();
    const mask = (text: string) => redactSecretText(text, scanners) ?? REDACTED;
    const { redact, redactCause } = makeLogValueRedactor(mask);

    let message: unknown = REDACTED;
    let cause: Cause.Cause<unknown> = Cause.empty;
    let annotations: Record<string, unknown> = {};
    let spans: Array<[string, number]> = [];
    try {
      message = redact(options.message);
      cause = redactCause(options.cause);
      annotations = redact(options.fiber.getRef(CurrentLogAnnotations)) as Record<string, unknown>;
      spans = options.fiber.getRef(CurrentLogSpans).map(([label, time]) => [mask(label), time]);
    } catch {
      // A log value may throw during inspection or custom redaction.
    }
    const context = options.fiber.context.pipe(
      Context.add(CurrentLogAnnotations, annotations),
      Context.add(CurrentLogSpans, spans),
    );
    const fiber: typeof options.fiber = Object.create(options.fiber, {
      context: { value: context },
    });
    for (const sink of loggers) sink.log({ ...options, message, cause, fiber });
  });
});

export const layerRedactedLogs = <E, R>(
  sinks: readonly (LogSink | Effect.Effect<LogSink, E, R>)[],
  options: Parameters<typeof Logger.layer>[1],
) => Logger.layer([makeServerLogRedactor(sinks)], options);
