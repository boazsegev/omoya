/** Landing page: product claims restate the root README. */
import { escapeHtml, page } from "./html.js";
import { site } from "../site.js";

const README = `${site.repository}/blob/main/README.md`;
const GUIDE = `${site.repository}/blob/main/GUIDE.md`;
const QUICKSTART = [
  ["bunx omoya --login", "Connect a model"],
  ["bunx omoya", "Start an agent session"],
];
const ROUTES = [
  ["Terminal", "Inspect a tool call, edit context, or switch models without leaving your session.", `${GUIDE}#the-terminal-workspace`],
  ["Browser", "Open the web app and let the agent keep working when you close the tab.", `${GUIDE}#the-browser-app`],
  ["Scripts", "Run the agent from your shell and read its events as JSONL.", `${README}#from-a-script`],
  ["Library", "Embed the same agent engine in your own program.", `${GUIDE}#embed-the-library`],
];

function quickstart() {
  const commands = QUICKSTART.map(([command]) => command).join("\n");
  return `<div class="terminal quickstart" id="quickstart" data-quickstart>
    <div class="terminal-bar"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="terminal-title">Your first session</span><button type="button" class="terminal-replay" hidden>Replay</button><button type="button" class="copy" data-copy="${escapeHtml(commands)}">Copy</button></div>
    <div class="quickstart-body">
      <ol class="terminal-body">
${QUICKSTART.map(([command, note], i) => `        <li style="--i:${i};--chars:${command.length}"><span class="prompt" aria-hidden="true">$</span><code class="cmd">${escapeHtml(command)}</code><span class="note">${note}</span></li>`).join("\n")}
      </ol>
    </div>
  </div>`;
}

function interfaceScreenshot(surface, label, width, height, alt) {
  return ["light", "dark"].map((theme) => {
    const src = `/assets/omoya-${surface}${theme === "light" ? "-light" : ""}.png`;
    return `      <a class="interface-preview-${theme}" href="${src}" target="_blank" rel="noopener" data-screenshot="${escapeHtml(label)}" aria-label="Enlarge ${escapeHtml(label)} screenshot"><img src="${src}" width="${width}" height="${height}" loading="lazy" decoding="async" alt="${escapeHtml(alt)}"></a>`;
  }).join("\n");
}

export function homePage() {
  return page({
    title: site.title,
    description: site.description,
    path: "/",
    body: `<section class="hero home-hero">
  <div class="home-intro">
  <svg class="hero-logo" viewBox="0 0 512 512" width="96" height="96" aria-hidden="true" focusable="false"><rect width="512" height="512" rx="112"/><circle cx="256" cy="256" r="142"/><path d="M218 207 274 256 218 305 M282 305h38"/></svg>
  <p class="eyebrow">Omoya · an AI agent harness</p>
  <h1>See what your agent <em>sees</em>.</h1>
  <p class="lede">Omoya runs an AI agent in your terminal, in a browser, from a script, or inside your program. See what the model receives, which tools it calls, and what it changes.</p>
  </div>
  <div class="hero-start">
    <p class="section-kicker">Quickstart</p>
    <p>Install <a href="https://bun.sh/">Bun</a>, then run:</p>
    ${quickstart()}
    <p class="hero-links"><a href="${GUIDE}">User guide →</a><a href="./api/">API reference</a><a href="${README}#try-it-now">Other installs</a></p>
  </div>
</section>
<section aria-labelledby="preview-heading" class="band">
  <p class="section-kicker">A look inside</p>
  <h2 id="preview-heading">See the work, not just the answer.</h2>
  <p class="lede">Here, Omoya opens the project README and summarizes it. In either interface, you can inspect what the tool returned for yourself.</p>
  <div class="interface-previews">
    <figure class="reveal">
${interfaceScreenshot("web", "Browser", 1100, 680, "Omoya Web app showing the Field Notes project sidebar, an expanded README tool result, and the agent’s summary.")}
      <figcaption><strong>Browser</strong> · Expand a tool card to see what came back. Select the image to enlarge.</figcaption>
    </figure>
    <figure class="reveal">
${interfaceScreenshot("tui", "Terminal", 2200, 1268, "Omoya Terminal UI showing the same Field Notes conversation, with the README result and the status bar visible.")}
      <figcaption><strong>Terminal</strong> · Press <kbd>Ctrl-O</kbd> to inspect the conversation.</figcaption>
    </figure>
  </div>
</section>
<section aria-labelledby="control-heading" class="band split home-control">
  <div class="reveal">
    <p class="section-kicker">You’re in control</p>
    <h2 id="control-heading">Change what the model sees.</h2>
    <p>You can edit the context, rewind a conversation, or fork it to try a different approach.</p>
  </div>
  <div class="callout reveal">
    <h3>Keep the work in your project.</h3>
    <p>File tools keep agents in the project. Bash runs from the working folder and rejects <code>cd</code>. The OS sandbox keeps writes inside the working folder and its subfolders.<sup><a href="#project-boundary-note" aria-label="Note on reading outside the project">*</a></sup></p>
    <p id="project-boundary-note"><small>* A model intent on reading outside the project may still succeed. Tool messages guide cooperative models to stay in the project; they can't enforce a read boundary the OS doesn't enforce.</small></p>
    <a href="${GUIDE}#folder-boundaries-and-safe-mode">Folder boundaries and safe mode →</a>
  </div>
</section>
<section aria-labelledby="routes-heading" class="band">
  <p class="section-kicker">One core, four ways to run it</p>
  <h2 id="routes-heading">How do you want to use Omoya?</h2>
  <div class="grid home-routes">
${ROUTES.map(([label, body, href]) => `    <a class="card reveal" href="${href}"><h3>${label} <span aria-hidden="true">↗</span></h3><p>${body}</p></a>`).join("\n")}
  </div>
  <p class="home-more">Also in the guide: <a href="${GUIDE}#providers">Providers</a> · <a href="${GUIDE}#sessions-and-jobs">Sessions and jobs</a> · <a href="${GUIDE}#settings">Settings</a></p>
</section>
<dialog class="screenshot-viewer" aria-labelledby="screenshot-title">
  <div class="screenshot-toolbar">
    <h2 id="screenshot-title">Screenshot</h2>
    <a target="_blank" rel="noopener">Open original ↗</a>
    <form method="dialog"><button autofocus>Close</button></form>
  </div>
  <div class="screenshot-stage"><img alt=""></div>
</dialog>`,
  });
}
