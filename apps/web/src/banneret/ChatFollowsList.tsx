// Banneret Hub: what `memory.chatFollows` answered, in the server's order: the instruction files,
// the checks on them, the Hub's memory rules, then the company's rules.
import type { ChatFollows } from "@t3tools/contracts";
import { useId, useState } from "react";
import { Button } from "../components/ui/button";
import {
  boxList,
  checkTitle,
  companyToolLine,
  fileStateLabel,
  levelLabel,
  providerMemoryLine,
  unknownLevelsLine,
} from "./chatFollows.logic";

function RuleText({ text }: { readonly text: string }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const preview = Array.from(text).slice(0, 220).join("");
  const long = preview.length < text.length;
  const space = preview.lastIndexOf(" ");
  const excerpt = space > 160 ? preview.slice(0, space) : preview;
  return (
    <>
      <span id={id} className="block whitespace-pre-wrap [overflow-wrap:anywhere]">
        {long && !expanded ? excerpt.trimEnd() + "…" : text}
      </span>
      {long ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="-ml-1"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show less" : "Show full rule"}
        </Button>
      ) : null}
    </>
  );
}

export function ChatFollowsList({ follows }: { readonly follows: ChatFollows }) {
  const { provider, files, checks, memory, company } = follows;
  const unknown = unknownLevelsLine(follows);
  return (
    <div className="mt-3 grid min-w-0 gap-3">
      <section aria-label="Instruction files" className="grid gap-1">
        <h4 className="font-medium">Instruction files {provider.name} reads</h4>
        {!provider.profile ? (
          <p className="text-muted-foreground">
            The Hub has no profile for {provider.name}, so it cannot list its files.
          </p>
        ) : files.length === 0 ? (
          <p className="text-muted-foreground">No instruction file was found.</p>
        ) : (
          <ol className="grid gap-1.5">
            {files.map((file) => (
              <li key={file.path} className={file.importedBy ? "pl-4" : undefined}>
                <span className="break-all font-mono text-xs">{file.path}</span>
                <span className="block text-muted-foreground text-xs">
                  {levelLabel(file.level)} · {fileStateLabel(file)}
                  {file.importedBy ? ` · Brought in by ${file.importedBy}` : ""}
                </span>
                {file.detail ? (
                  <span className="block text-muted-foreground text-xs">{file.detail}</span>
                ) : null}
              </li>
            ))}
          </ol>
        )}
        {unknown ? <p className="text-muted-foreground">{unknown}</p> : null}
      </section>
      {checks.length > 0 ? (
        <section aria-label="Checks" className="grid gap-1">
          <h4 className="font-medium">Worth a look</h4>
          <ul className="grid gap-1.5">
            {checks.map((check) => (
              <li key={`${check.kind}:${check.path}:${check.line ?? ""}`}>
                {checkTitle(check.kind)}
                <span className="block break-all font-mono text-xs">
                  {check.path}
                  {check.line ? `:${check.line}` : ""}
                </span>
                <span className="block text-muted-foreground text-xs">{check.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-label="Memory rules" className="grid gap-1">
        <h4 className="font-medium">Memory rules</h4>
        <p className="text-muted-foreground">
          {memory.boxes.length === 0
            ? "Hub memory is off for this chat."
            : `This chat reads: ${boxList(memory.boxes)}.`}{" "}
          {providerMemoryLine(follows)}
        </p>
        {memory.rules.length > 0 ? (
          <ol className="grid gap-1.5">
            {memory.rules.map((rule) => (
              <li key={`${rule.layer}:${rule.key}`}>
                <RuleText text={rule.text} />
                <span className="block text-muted-foreground text-xs">
                  {boxList([rule.layer])}
                  {rule.standing ? " · Standing rule" : ""}
                  {rule.paths?.length ? ` · Only for ${rule.paths.join(", ")}` : ""}
                </span>
              </li>
            ))}
          </ol>
        ) : null}
        {memory.omitted > 0 ? (
          <p className="text-muted-foreground">
            {memory.omitted} {memory.omitted === 1 ? "note" : "notes"} did not fit.
          </p>
        ) : null}
      </section>
      {company ? (
        <section aria-label="Company rules" className="grid gap-1">
          <h4 className="font-medium">{company.name}'s rules</h4>
          <p className="text-muted-foreground">
            {company.joinPageLinked
              ? "A file this chat reads sends the agent to the join page."
              : "No file this chat reads sends the agent to the join page."}
          </p>
          {company.policy === "unreadable" ? (
            <p className="text-muted-foreground">
              The Hub could not read the company's rules, so every tool asks first.
            </p>
          ) : (
            <ul>
              {company.tools.map((tool) => (
                <li key={tool.id}>{companyToolLine(tool)}</li>
              ))}
            </ul>
          )}
          {company.memory?.allowed ? (
            <p>
              Memory boxes allowed:{" "}
              {company.memory.allowed.length ? boxList(company.memory.allowed) : "none"}
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
