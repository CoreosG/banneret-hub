// @effect-diagnostics nodeBuiltinImport:off -- format the arguments exactly once before the console writes.
import * as NodeUtil from "node:util";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Redactable from "effect/Redactable";
import { CurrentLogAnnotations, CurrentLogSpans } from "effect/References";
import * as HttpBody from "effect/http/HttpBody";
import type { LogsData } from "effect/observability/OtlpLogger";
import type { AnyValue, KeyValue } from "effect/observability/OtlpResource";
import { OtlpSerialization } from "effect/observability/OtlpSerialization";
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

const MAX_LOG_LENGTH = 1024 * 1024;
const WITHHELD = "[log line withheld: too large to check]";
type Policy = typeof LocalSecretPolicy.Service;
type LogOptions = Logger.Options<unknown>;
type LogSink = Logger.Logger<unknown, unknown>;

function withContext(options: LogOptions, context: LogOptions["fiber"]["context"]) {
  const fiber: LogOptions["fiber"] = Object.create(options.fiber, { context: { value: context } });
  return { ...options, fiber };
}

function redactConsole(options: LogOptions, policy: Policy) {
  const console = options.fiber.getRef(Console.Console);
  const scanners = policy.scanners();
  const serialize = (args: ReadonlyArray<unknown>) => {
    try {
      const line = NodeUtil.format(...args);
      if (line.length > MAX_LOG_LENGTH || Buffer.byteLength(line) > MAX_LOG_LENGTH) return WITHHELD;
      return scanners ? (redactSecretText(line, scanners) ?? WITHHELD) : REDACTED;
    } catch {
      return REDACTED;
    }
  };
  return withContext(
    options,
    Context.add(options.fiber.context, Console.Console, {
      ...console,
      log: (...args) => console.log(serialize(args)),
      error: (...args) => console.error(serialize(args)),
      groupCollapsed: (...args) => console.groupCollapsed(serialize(args)),
    }),
  );
}

function redactTrace(options: LogOptions, policy: Policy) {
  const scanners = policy.scanners();
  const mask = (text: string) => redactSecretText(text, scanners) ?? REDACTED;
  const { redact, redactCause } = makeLogValueRedactor(mask);
  try {
    const annotations = redact(options.fiber.getRef(CurrentLogAnnotations)) as Record<
      string,
      unknown
    >;
    const spans = options.fiber
      .getRef(CurrentLogSpans)
      .map(([label, time]): [string, number] => [mask(label), time]);
    const context = options.fiber.context.pipe(
      Context.add(CurrentLogAnnotations, annotations),
      Context.add(CurrentLogSpans, spans),
    );
    return withContext(
      {
        ...options,
        message: redact(options.message),
        cause: redactCause(options.cause),
      },
      context,
    );
  } catch {
    return withContext(
      { ...options, message: REDACTED, cause: Cause.empty },
      options.fiber.context.pipe(
        Context.add(CurrentLogAnnotations, {}),
        Context.add(CurrentLogSpans, []),
      ),
    );
  }
}

function redactOtlpValues(data: LogsData, scanners: NonNullable<ReturnType<Policy["scanners"]>>) {
  // OTLP splits typed attributes into key/value pairs and encodes object messages
  // as JSON string values. Check this text before the wire encoding adds escapes.
  const fields: Array<{ prefix: string; value: { stringValue: string } }> = [];
  let length = 0;
  function collect(text: string, prefix: string) {
    length += prefix.length + text.length;
    const value = { stringValue: text };
    fields.push({ prefix, value });
    return value;
  }
  function visit(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(visit);
    if (!node || typeof node !== "object" || node instanceof Uint8Array) return node;
    const pair = node as Partial<KeyValue>;
    const text = pair.value?.stringValue;
    if (typeof pair.key === "string" && typeof text === "string") {
      return { ...pair, value: collect(text, `${pair.key}: `) };
    }
    const value = node as AnyValue;
    if (typeof value.stringValue === "string") return collect(value.stringValue, "");
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, visit(value)]));
  }
  const output = visit(data) as LogsData;
  if (length > MAX_LOG_LENGTH) return;
  let values = fields.map(({ prefix, value }) => prefix + value.stringValue);
  for (const scanner of scanners) {
    const safe = scanner.redactAll(values);
    if (!safe) return;
    values = safe;
  }
  fields.forEach(({ prefix, value }, index) => {
    const safe = values[index]!;
    value.stringValue = safe.startsWith(prefix) ? safe.slice(prefix.length) : REDACTED;
  });
  return output;
}

function redactOtlpSerialization(base: typeof OtlpSerialization.Service, policy: Policy) {
  const decoder = new TextDecoder();
  const placeholder = (message: string) =>
    base.logs({
      resourceLogs: [
        {
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: "0",
                  observedTimeUnixNano: "0",
                  attributes: [],
                  droppedAttributesCount: 0,
                  body: { stringValue: message },
                },
              ],
            },
          ],
        },
      ],
    });
  return {
    ...base,
    logs: (data: LogsData) => {
      const scanners = policy.scanners();
      if (!scanners) return placeholder(REDACTED);
      const mask = (text: string) => redactSecretText(text, scanners) ?? WITHHELD;
      try {
        const checked = redactOtlpValues(data, scanners);
        if (!checked) return placeholder(WITHHELD);
        const body = base.logs(checked);
        if (body._tag !== "Uint8Array" || body.contentLength > MAX_LOG_LENGTH) {
          return placeholder(WITHHELD);
        }
        const wire = body.text ?? decoder.decode(body.body);
        const safe = mask(wire);
        if (safe === wire) return body;
        if (safe === WITHHELD) return placeholder(WITHHELD);
        // Binary field lengths cannot survive a text replacement.
        if (body.contentType !== "application/json") return placeholder(REDACTED);
        JSON.parse(safe);
        return HttpBody.text(safe, body.contentType);
      } catch {
        return placeholder(REDACTED);
      }
    },
  };
}

const makeServerLogRedactor = Effect.fnUntraced(function* <E, R>(
  sinks: readonly (LogSink | Effect.Effect<LogSink, E, R>)[],
) {
  const policy = yield* LocalSecretPolicy;
  const loggers = yield* Effect.forEach(sinks, (sink) => {
    if (Logger.isLogger(sink)) {
      return Effect.succeed(
        Logger.make((options) =>
          sink.log(
            sink === Logger.tracerLogger
              ? redactTrace(options, policy)
              : redactConsole(options, policy),
          ),
        ),
      );
    }
    return sink.pipe(
      Effect.updateService(OtlpSerialization, (base) => redactOtlpSerialization(base, policy)),
    );
  });
  return Logger.make((options) => {
    for (const sink of loggers) sink.log(options);
  });
});

export const layerRedactedLogs = <E, R>(
  sinks: readonly (LogSink | Effect.Effect<LogSink, E, R>)[],
  options: Parameters<typeof Logger.layer>[1],
) => Logger.layer([makeServerLogRedactor(sinks)], options);
