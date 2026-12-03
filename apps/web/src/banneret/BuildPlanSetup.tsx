import { QuietLine } from "./ui/QuietLine";
import { TYPE } from "./ui/tokens";

const contract = "https://github.com/CoreosG/banneret-hub/blob/main/docs/banneret/relay-v1";

export function BuildPlanSetup() {
  return (
    <div className="flex max-w-prose flex-col gap-2">
      <QuietLine fact="Add a plan file to see the stages of your build here." />
      <details className={TYPE.meta}>
        <summary className="w-fit cursor-pointer font-medium text-foreground">
          Set up a plan
        </summary>
        <p className="mt-2">
          A plan file lists the stages, work items and what each item depends on. Start with the{" "}
          <a
            className="inline-block underline"
            href={`${contract}/stage-plan.schema.json`}
            target="_blank"
            rel="noreferrer"
          >
            stage plan schema
          </a>{" "}
          and the{" "}
          <a
            className="inline-block underline"
            href={`${contract}/examples/stage-plan.json`}
            target="_blank"
            rel="noreferrer"
          >
            example plan
          </a>
          .
        </p>
        <p className="mt-2">
          In relay settings, add an entry to <code>stagePlans</code> with an <code>id</code>, a{" "}
          <code>title</code> and a <code>location</code>. Set the location's <code>source</code> to{" "}
          <code>file</code> for a local file, with its absolute <code>path</code>. For a plan in a
          repository, use <code>knowledge</code> with its <code>repo</code> and <code>path</code>.
        </p>
      </details>
    </div>
  );
}
