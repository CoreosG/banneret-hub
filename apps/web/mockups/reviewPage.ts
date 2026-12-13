// oxlint-disable effecttsgo/node-builtin-import -- part of the capture script, which runs under plain Node.
// The review page: every screen with its recommendation, its screenshots and its known gaps. Plain
// static HTML that reads only the images beside it. `capture.ts` writes it after a run.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { MOCKUP_SCREENS, type MockupScreen } from "./manifest.ts";

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

const number = (screen: MockupScreen) => Number(screen.id.slice(0, 2));

function images(output: string, screen: MockupScreen, state: string, label: string, suffix = "") {
  return (["light", "dark"] as const)
    .map((theme) => {
      const file = `${screen.id}/${state}-${theme}${suffix}.webp`;
      if (!NodeFS.existsSync(NodePath.join(output, file)))
        return `<p class="missing ${theme}">Not captured</p>`;
      return `<a class="${theme}" href="${file}"><img loading="lazy" src="${file}" alt="${escape(
        `${screen.title}: ${label}, ${theme}`,
      )}" width="${suffix ? 900 : 1440}" height="${suffix ? 700 : 900}"></a>`;
    })
    .join("");
}

const figure = (caption: string, content: string, narrow = false) =>
  `<figure${narrow ? ' class="narrow"' : ""}><figcaption>${escape(caption)}</figcaption>${content}</figure>`;

function section(output: string, screen: MockupScreen) {
  const figures = screen.states.flatMap(([state, label]) => [
    figure(label, images(output, screen, state, label)),
    ...(screen.narrow?.includes(state)
      ? [figure(`${label}, small window`, images(output, screen, state, label, "-900"), true)]
      : []),
  ]);
  return `<section id="${screen.id}">
<h2>${number(screen)}. ${escape(screen.title)}</h2>
<p>${escape(screen.what)}</p>
<p class="rec"><strong>Recommendation.</strong> ${escape(screen.recommendation)}</p>
${screen.gaps ? `<p class="gaps"><strong>Known gaps.</strong> ${escape(screen.gaps)}</p>` : ""}
<div class="grid">${figures.join("\n")}</div>
</section>`;
}

const STYLE = `
:root { --bg:#fff; --text:#18181b; --muted:#63636b; --line:#e4e4e7; --soft:#f4f4f5; --accent:#1d4ed8; }
body[data-theme="dark"] { --bg:#0f0f11; --text:#ececee; --muted:#a1a1aa; --line:#2c2c31; --soft:#1b1b1f; --accent:#8ab0ff; }
body { margin:0; background:var(--bg); color:var(--text); font:15px/1.55 system-ui, sans-serif; }
main { max-width:1280px; margin:0 auto; padding:0 16px 64px; }
header { position:sticky; top:0; z-index:1; background:var(--bg); border-bottom:1px solid var(--line); padding:10px 16px; display:flex; gap:12px; align-items:center; justify-content:space-between; }
button { font:inherit; color:inherit; background:var(--soft); border:1px solid var(--line); border-radius:8px; padding:4px 12px; cursor:pointer; }
a { color:var(--accent); }
section { padding-top:40px; scroll-margin-top:48px; }
h1 { font-size:22px; } h2 { font-size:19px; margin:0 0 6px; }
p { margin:6px 0; max-width:80ch; }
.rec { background:var(--soft); border-radius:8px; padding:10px 12px; }
.gaps { color:var(--muted); }
.grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%, 520px), 1fr)); gap:20px; margin-top:16px; }
figure { margin:0; } figcaption { font-weight:600; font-size:13px; margin-bottom:6px; }
img { display:block; width:100%; height:auto; border:1px solid var(--line); border-radius:8px; }
.narrow img { max-width:450px; }
.dark, body[data-theme="dark"] .light { display:none; }
body[data-theme="dark"] .dark { display:block; }
`;

export function writeReviewPage(output: string) {
  const contents = MOCKUP_SCREENS.map(
    (screen) =>
      `<li value="${number(screen)}"><a href="#${screen.id}">${escape(screen.title)}</a> (${screen.states.length} states)</li>`,
  );
  NodeFS.writeFileSync(
    NodePath.join(output, "index.html"),
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Banneret Hub mockups, round 2</title>
<style>${STYLE}</style>
</head>
<body>
<header><strong>Banneret Hub mockups, round 2</strong><button type="button" id="theme">Show dark</button></header>
<main>
<h1>${MOCKUP_SCREENS.length} screens to approve</h1>
<p>Each picture is the real app, drawn by its own components with sample data. The new pieces are not switched on anywhere. Click a picture to see it full size.</p>
<p>Screen 13 (permission modes a company blocks) was dropped from this round.</p>
<ol>${contents.join("")}</ol>
${MOCKUP_SCREENS.map((screen) => section(output, screen)).join("\n")}
</main>
<script>
const button = document.getElementById("theme");
const set = (dark) => {
  document.body.dataset.theme = dark ? "dark" : "light";
  button.textContent = dark ? "Show light" : "Show dark";
};
set(matchMedia("(prefers-color-scheme: dark)").matches);
button.addEventListener("click", () => set(document.body.dataset.theme !== "dark"));
</script>
</body>
</html>
`,
  );
}
