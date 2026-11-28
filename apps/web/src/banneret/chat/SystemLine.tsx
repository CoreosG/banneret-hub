import { Ending } from "./AgentAskCards";
import type { SystemSentence } from "./systemSentence";

/** A system line in the Hub's words. The relay's own text stays in the tooltip and the description. */
export function SystemLine({ text, reason, relayText }: SystemSentence & { relayText: string }) {
  return (
    <div>
      <Ending text={text} code={relayText} />
      {reason && <p className="whitespace-pre-wrap">{reason}</p>}
    </div>
  );
}
