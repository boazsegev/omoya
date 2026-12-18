# Changelog

Releases are listed newest first. The embedded library follows [Semantic Versioning](https://semver.org/); App and GTUI APIs do not. Model-facing tool schemas may change between runs because agents receive the current tool catalog.

## [Unreleased]

## [0.3.7] - 2027-01-01

[Changes since 0.3.6](https://github.com/boazsegev/omoya/compare/0.3.6...0.3.7).

### Added

- Live agents can join or leave parent/child trees, including across projects, through Web sidebar dragging, Settings › Agent › Parent, the command palette, or the TUI's Agent settings › Parent menu. Agents keep their project, folder, conversation, effective permissions, and children. Work continues during a move; replies go to the parent present when the work finishes. These links last only for the current run, and the Web app asks before linking projects.
- Dragging an agent onto another project's heading in the Web sidebar forks a copy into that project, after confirmation. The copy keeps the conversation, loaded skills, and permissions, follows the other project's instructions, and works in its folder; the original is unchanged. Library hosts use `agent.fork({ env })`.
- An agent can work in another project's folder: drag a project's heading onto it in the Web sidebar, or use Settings › Agent › Works in. It writes only there, still reads its own project, and keeps its own settings and session. The folder can change at any time, for workers too, and is restored with the session. Library hosts set `agent.folder`, which now also accepts a folder outside the parent's for an existing worker.
- `worker-create` resolves `subfolder` from the creating agent's current folder instead of the project folder, so it also works after the agent's folder changes.
- `agent.childAdd(child)` and `agent.childRemove(child)` let library hosts move live agents. `Agent.EVENT.PARENT_CHANGED` reports the old and new parent; `agent.worker` distinguishes parent-created workers from independent or moved agents.
- Web sidebar parent agents can collapse their child lists without stopping agents or changing the selected conversation. Collapse choices survive sidebar refreshes; an animated “Team” label shows working descendants even while hidden, and a warning indicates descendants waiting for a response.
- Web endpoint settings and the TUI Models menu show why an endpoint's live model list failed while a cached or built-in list is in use. Embedders can read the reason from `listError` on `env.models()` entries.
- TUI and Web tool cards show when each call was made and whether it is being written, queued, or running. Finished cards show the call's run time, plus the wait before it started when that reached one second. Resumed sessions show no times.
- `bash.target` saves complete, unmodified stdout to a file instead of returning it inline, for foreground or background commands. It replaces the destination, creates missing parent folders, and requires write permission. Results report the saved byte count, stderr, and any exit code.
- `Agent.EVENT.TOOL_RESULT` payloads include `duration`, the call's own run time in milliseconds.
- Web chat shows `markdown` and `md` code blocks as rendered Markdown, with a Source button for the raw text. Text and unlabelled blocks open as source and offer a Render button. Copy always copies the raw text.
- Web Settings has tabs reachable from the command palette and controls for initial thinking/tool-card expansion, composer suggestions, runaway guards, tool timeouts and parallel reads, web request rate, retries, default model concurrency, and endpoint request timeouts. Saved-setting fields show their source, offer reset where applicable, and report save failures. Number fields save on Enter or when left; Escape restores the stored value. Updates preserve unsaved text and clicks.
- Web settings edits update the source that already holds a value, or user settings shared by all projects when none does. Startup overrides remain run-only; running agents adopt changed context, retry, and tool policies after model selection.
- Web Settings has an MCP tab that lists servers with their status, offers sign-in, and adds or removes servers. Adding and removing need a local connection.
- `env.mcpAdd(name, config)` and `env.mcpRemove(name)` validate and save MCP server changes in user settings and update that environment's tools immediately. Other open environments pick them up at their next tool refresh or restart. Removing a server retains sign-in tokens and leaves open connections pooled until static `Env.close()`.
- `env.settingsScope(path)` identifies run-only, project, and user settings; `undefined` denotes a default or read-only package value.
- Bundled `role-manager`, `role-supervisor`, and `role-critic` prompts start an agent with a defined responsibility: directing delegated work, delivering it, or evaluating it independently. Type your assignment after the prompt name, or put `/task` on the next line to also record durable task state.
- `Context.automaticName` and the `automaticName` constructor option expose whether a session label was generated, preserving that information through resume and compaction.

### Changed

- **BREAKING:** Errors thrown by library event listeners no longer propagate to the code that caused the event. `Agent` and `Env` report them on stderr and continue. Throwing from `Env.EVENT.AGENT_ADDED` still refuses the agent, and `CLOSE_MARKED`/`CLOSED` errors still reject `agent.close()`. Throwing from `Agent.EVENT.TOOL_EXECUTE` refuses that call with a tool error the model can read, instead of ending the turn.
- The TUI and Web new-chat screens list every available prompt instead of only the first six.
- Project descriptions in Web Settings › Projects save as you type, without a button, and show whether the save succeeded.
- The bundled `task` prompt respects assigned ownership: it can progress by delegation, and hands task state to the records' owner when the agent must not write them.
- `process-list` lists only running background processes by default and counts the finished ones it hides. Pass `all: true` to list finished processes with their exit state.
- Percentage-based plan consumption displays as `8%` instead of `8/100` in TUI status and TUI/Web usage details. Kimi subscription allowances out of 100 are recognized as percentages; count and currency quotas keep their existing formatting.
- Web startup opens the most recently used project in the all-projects or group view, using saved project model-use timestamps. Explicit project URLs and session requests still take precedence.
- Users and hosts can allow a worker to create its own workers by setting its `delegate` permission. It still starts denied.
- **BREAKING:** Renaming a child to a sibling's name now throws `TypeError`. Library hosts must choose unique sibling names and handle rejected renames.
- Web saved-session project sections start collapsed in multi-project views and retain the user's choices during sidebar refreshes.
- Web code blocks wrap long lines instead of scrolling sideways. A Wrap button on chat code blocks turns this off for all blocks, and the browser remembers the choice.
- Model lists refresh every six hours, so long-running processes pick up new models without a restart.
- The built-in Anthropic fallback list includes Claude Opus 5.6, Sonnet 5.6, and Fable 5.2.
- Built-in syntax highlighting in TUI code blocks and Web file previews recognizes types (including C `size_t`, `int64_t`, and custom type names), function calls, literals, variables, and data keys. It has word lists and comment rules for about 25 languages, uses a generic tokenizer for others, and colors comments and strings that span lines.

### Fixed

- Unexpected errors no longer end Web, TUI, headless agent, or Jobs processes and lose running work. Omoya logs a detailed “UNPROTECTED ERROR DETECTED” report on stderr and keeps running; the TUI shows a notice and prints the report on exit. Startup errors still exit.
- A Web connection that fails, for example because its agent cannot be created, shows an error in that browser instead of stopping the server.
- A background command whose saved output cannot be checked still completes, with the reason in its result.
- `.sh`, `.bash`, and `.zsh` files are identified as shell scripts (`text/x-shellscript`) by `file-read` and attachments, and local ones can be read with `web-fetch`. More image, document, audio, video, archive, and font extensions are recognized too.
- Messaging a worker that is closing no longer crashes Omoya and interrupts work in every open project; `worker-message` reports that the message was not sent. Workers that finish while their parent closes, and TUI messages to a closing agent, no longer crash it either.
- Web sidebar agents stay selectable while they show a status or a waiting-for-response warning. The labels no longer squeeze out the agent's name, and clicking them selects the agent.
- Web auto-compaction controls show the saved thresholds instead of always showing the defaults of 40% and 200,000 tokens.
- Web saved-session counts include all sessions, not just the loaded recent page. Library hosts can read the pre-limit count from the non-enumerable `total` property on arrays returned by `Context.listAsync()`.
- Renaming an agent also names its automatically labelled session, including after compaction or resume, without replacing an explicitly chosen session name.
- Agents can always message and close their existing workers. The `delegate` permission now applies only to creating new workers.
- A failed Anthropic or Kimi model-list request is retried instead of silently leaving the built-in list in place, which could hide newly released models.

## [0.3.6] - 2026-12-18

[Changes since 0.3.5](https://github.com/boazsegev/omoya/compare/0.3.5...0.3.6).

### Added

- `web-fetch` accepts HTTP `method`, string-valued `headers`, and a string `body` for API requests. GET and HEAD reject bodies; local files reject HTTP options. Mutating methods require write permission and return redirects without following them. Custom HTTP requests use the package client, bypass provider/MCP routing and caches, and are not automatically replayed; cross-origin read redirects strip sensitive custom headers.
- `web-fetch.target` saves complete HTTP responses or local files without the inline provenance wrapper or paging limits, returning `{status, headers, path, bytes}`. HTML/XHTML converts to Markdown with a `.md` filename; other formats preserve exact bytes and the requested filename. `raw: true` skips HTML conversion, preserving original bytes when saving and returning unconverted text inline. Saving requires write permission and uses guarded atomic writes.
- `web-fetch.offset` and `web-fetch.limit` page inline results by Unicode character, with a continuation offset when more content remains. Paging also applies to textual provider and MCP results.
- TUI and Web composers expand registered `/prompt` or `//prompt` references at the start of later lines, alongside surrounding text, and offer prompt completion there. Expansion fills the composer for review rather than sending immediately; inserted prompt bodies are not expanded recursively.
- TUI file-tool headers link explicit file paths, including splice sources and targets, to files relative to the viewed agent's folder.
- Web Files adds “Files read” and “Files changed” lists for the selected agent's recorded file activity. These lists are agent-local, in-memory records, not a complete filesystem audit.
- Web Markdown displays direct HTTP(S) images inline, with lazy loading and no referrer header. Viewing a conversation can therefore contact the image hosts.
- Bundled `housekeeping` and `proofread` prompts support project maintenance and focused proofreading.
- `job-schedule` accepts `schedule: {once: true}` to create or reset a one-shot task. Its model-facing schema now advertises structured schedules with exactly one of `once`, `at`, or `every`, and an optional `days` array for recurring schedules; legacy schedule strings remain accepted at runtime.

### Changed

- **BREAKING:** MCP connections are owned globally by the `Env` class and shared across Env instances with matching server configuration and credentials. Closing or refreshing an instance no longer stops a connection, even when no instances still use it. Embedders that relied on instance teardown for MCP shutdown must await static `Env.close()` when shared connections should stop; it does not close project Envs.
- **BREAKING:** Playwright MCP launch arguments pass through unchanged: Omoya no longer supplies a unique browser profile or appends a launch identifier to `--user-data-dir`. Configure distinct profile paths or Playwright's `--isolated` mode when independent connections or Omoya processes must not share or contend for a persistent browser profile.
- `Agent.children` and the Web worker tree list newly created and recently messaged or replying workers first. `Agent.EVENT.CHILD_ACTIVITY` reports direct-worker message activity.
- `request` and `worker-create` no longer embed model inventories in their schemas; use `worker-status({models:true})` to discover available models. Explicit model names are trimmed, and omission aliases such as `inherit`, `default`, and `auto` use the caller's current model.
- Web HTML previews open directly in a sandboxed page rather than an iframe inside the preview wrapper. Scripts, forms, and remote resource requests remain disabled.
- Web sidebar Links lists external HTTP(S) destinations rather than local file references; Media continues to include local and remote images.

### Fixed

- Shared MCP connections retain stable configuration and credential identity after an originating environment changes or removes its server settings, preventing later callers from reusing corrupted connection data.
- Settings polling no longer overwrites newer local edits with an older asynchronous read after saving, preventing deleted project pins from reappearing in memory.
- Web Media preserves image alt text as resource labels, including escaped characters.
- Read-only root agents can use the `request` tool, including to reply to contacts, when `can.request` permits it. Read-only responders no longer lose their reply tool solely because they cannot write files.
- `web-fetch` decodes Unicode byte order marks and HTML/XML encoding declarations, in addition to HTTP charset headers, preventing garbled text when converting documents that are not UTF-8.
- Web file-tool cards link all explicit paths, including splice sources and targets, rather than only a matching argument summary.
- Switching Web agents clears the previous transcript when the new session packet has no history. Files, Links, and Media views keep state separate across agent/session switches, and changing sidebar modes resets the shared scroll position.

## [0.3.5] - 2026-11-28

### Added

- `IO.fileSupports(mime)` queries provider-declared file support for the current endpoint and model without network access. Provider plugins can declare a synchronous `capabilities.files` predicate.
- `web-fetch` reads `file://<agent-relative-path>` HTML, text and JSON files through its existing conversion pipeline. Local reads are bounded, reject symlinks and traversal, bypass remote backends and do not cache results.
- Bundled `md2docx` converts Markdown files into styled sibling DOCX files using Omoya Markdown and guarded atomic writes, without a mandatory third-party dependency. Remove any custom `md2docx` tool wrapper before upgrading to avoid duplicate tool names.
- Web tool cards link the paths of file tools (`file-*` and legacy `read`, `write`, `edit`, `splice`) to existing project files and folders, using the same preview or reveal rules as the sidebar and Markdown links; missing paths and calls still being written stay plain text.
- Markdown renders a built-in subset of Mermaid flowcharts, sequence diagrams, and pie charts without dependencies. Web conversations and previews can enhance diagrams with a locally installed `mermaid` package, served from the same origin in a sandboxed frame; unsupported diagrams retain their source when enhancement is unavailable.
- Web Markdown links open supported project files in previews and reveal other existing targets in the host file explorer where available. Image previews and a preview-page “Show File” action extend file navigation; email addresses and `mailto:` links open an email client.
- Web sidebar Links and Media views collect URLs, local file references, tool file paths, and attachments from the current conversation. Compaction preserves conversation links and media for these views without adding them to provider history.
- The desktop Web sidebar can be resized by dragging its divider or using the keyboard.
- Dropping an external file into the Web composer inserts a project-file reference when its name, size, and contents match a unique project file; unmatched files remain attachments.
- `Env.projectNames(projects)` and `Env.projectLabel(projects, name)` provide canonical reachable-project names and display labels without exposing folder paths.

### Changed

- `file-read` defaults to `binary: "auto"` (also `false`): files use native processing only when the active provider declares support; otherwise they retain text/hex output. Use `binary: "force"` (also `true`) for hex and byte ranges. Supported files are sent whole. Plugins without a file capability declaration fall back to text/hex for this tool; existing attachments from other tools retain their legacy handling.
- Endpoint and MCP OAuth redirects now land on an Omoya-styled confirmation page that follows the system light or dark mode and explains a failed redirect. The Web sign-in dialog closes automatically after a successful sign-in, with no Done button.
- Web saved-session lists initially show the ten newest sessions per project, with expansion and full-history search on demand. Cached listings and unchanged-state suppression reduce repeated disk reads and idle Web updates.
- Matching MCP server configurations and credentials now share a connection across environments in one Omoya process. The first connecting environment supplies the stdio working directory; closing or refreshing another environment releases only its lease, and the last lease closes the connection.
- MCP catalogs honor server TTL hints on demand; missing or invalid TTLs make catalogs immediately stale, and OAuth catalogs refresh on every use. HTTP header-schema mismatches trigger one catalog refresh and retry; invalid header annotations exclude the affected tool.
- MCP tool discovery includes each remote tool's `inputSchema`, and failed calls report the server's error details.
- `Agent.request` ignores `safe` and `model` when contacting an existing agent; these options apply only when creating a new agent.

### Removed

- Removed the bundled `author` prompt. Use the `document-author` skill for long documents and source-heavy writing.

### Fixed

- MCP cancellation no longer lets one caller abort a connection handshake shared by other callers. Modern cancellation notifications include the required protocol metadata, and closing an environment waits for its MCP cleanup.
- Sandbox and daemon shutdown kill owned detached process groups, including descendants left behind after their group leader exits, rather than leaving background processes running.
- Markdown handles continued and nested list content, longer backtick and tilde fences, and escaped brackets in link labels more consistently. Web prose and lists detect their text direction independently while code remains left-to-right.
- Web session search includes saved session names and ignores stale search responses, preventing older results from replacing the current query.

## [0.3.4] - 2026-11-22

### Added

- Seven file tools separate discovery, reading, and mutations: `file-read`, `file-list`, `file-search`, `file-write`, `file-edit`, `file-splice`, and `file-edit-undo`. Edits and splices support undo/redo; whole-file writes do not.
- File inspection detects UTF-8/UTF-16 text and binary images from content, independently of extensions. Mutations preserve existing encoding and byte order marks, including splices between differently encoded files; new files use UTF-8.
- `file-list` and `file-search` accept exclusion globs that prune matching subtrees. Search also supports nonmatching-line selection and per-file line counts.
- Web settings and the Web/TUI `/session-delete-project!` command can delete saved sessions for the current project without affecting other projects, after confirmation. Library callers can restrict `Context.deleteAll({ cwd })` to one project's sessions.
- Web file previews now support HTML, source code, configuration files, and extensionless scripts with recognized shebangs, alongside Markdown. Open previews from the file tree's preview link or by double-clicking a supported file; the 10 MB limit still applies. HTML previews disable scripts, forms, and remote resource requests.
- Code previews include theme-aware built-in syntax highlighting for files up to 2 MiB. For files up to 1 MiB, an optional “Enhanced highlighting” button loads Highlight.js from cdnjs without sending file contents; larger previews remain plain text.
- `Omoya-Sakura` and `Indian-Summer` themes provide light and dark palettes.

### Changed

- The Web project menu groups views under a “Groups” heading with project counts and places the current-project check mark before its label.
- Named sessions in the Web sidebar show their name first, time and message count second, and a small text preview third.
- Web file previews recognize the new `file-read` headers and MIME metadata.
- The Web file tree hides `.DS_Store` files.

### Removed

- **BREAKING:** Removed the legacy `read`, `write`, `edit`, `splice`, and `edit-undo` tools. Update tool calls and integrations to their replacements, which use different arguments:
  - Use `file-read` for one file, `file-list` for names, and `file-search` for contents. `file-read.offset` is 1-based (negative values count from the end); `file-list.offset` and `file-search.offset` skip rows from 0. `limit` specifies a count.
  - Use `file-write`, `file-edit`, `file-splice`, and `file-edit-undo` for mutations. Splice ranges use inclusive `from`/`to` line numbers; an omitted, nonpositive, false, or reversed `target.to` inserts before `target.from` without deleting lines.
  - The new tools do not expose legacy `read.target`, byte/base64 modes, or `ask` arguments. `file-read` uses `lines: false` for text characters or a binary hex dump. Inspection budgets retain the `read` settings namespace.

### Fixed

- `worker-status` lists only models with free capacity, omitting unavailable models.
- The Web file browser follows project and conversation project switches while retaining each project's folder state.

## 0.3.3 — 2026-11-17

### Added

- Web project file tree with folder creation, uploads, and file-explorer reveal on local connections. Large folders display 100 entries at a time; replacing a file requires confirmation.
- File and folder references in the Web composer, including drag-and-drop from the file tree. References use project-relative paths and identify the project when it differs from the conversation's project.
- Markdown previews in a separate page using the project's theme and Markdown styles. Uploads and previews each have a 10 MB limit.
- `om --version` prints the package version without launching an app. The Web sidebar and TUI welcome screen also display the version.

### Fixed

- Agent and session renames stay synchronized when their names are linked. Independently named agents and sessions retain their separate names.
- Session renames accept whitespace in names and preserve it when saving, listing, and resuming. `/session-name` accepts multiword names in the TUI and Web.
- Compaction keeps the original session resumable and saves named continuations separately as `<session-name>-1`, `-2`, and so on, skipping names already in use.

## 0.3.2 — 2026-11-16

### Added

- `web-fetch` accepts `refresh: true` to bypass its recent-fetch cache and replace the cached entry.

### Changed

- The `web-fetch` cache defaults to 64 entries for 600 seconds, configured through `web.fetch.cacheMaxEntries` and `web.fetch.cacheSeconds`.
- TUI safe-mode status distinguishes published tools from runnable tools. Safe mode restricts execution without hiding tools from the agent.

### Fixed

- Web file and image uploads no longer stop working five minutes after connection. Upload keys remain valid until the browser disconnects; only pending file bytes expire after five minutes.
- Empty tool results become `(no output)` and emit an `OMOYA_EMPTY_TOOL_RESULT` warning naming the tool, instead of appearing as interrupted calls.
- Shell path checks no longer flag exempt development paths because of line continuations, trailing escapes, or filesystem-resolved spellings. OS sandbox restrictions are unchanged.
- Setting `web.fetch.cacheSeconds` to `0` disables caching, including when a response sends `max-age`.

## 0.3.1 — 2026-10-30

### Added

- TUI and Web indicators for agents waiting for a user response.
- Web transcript actions to roll back, fork, or delete through a selected message. Tool cards include their results.
- `note-list`, `note-read`, and `note-write` replace `note`. `note-write({notes: {title: patch}})` creates or updates notes; a null patch deletes a note. `note-read({titles?})` reads selected notes, or all notes when titles are omitted.
- Providers can report quota snapshots from HTTP 429 error headers.

### Changed

- Sessions created with `/new`, `/session-new`, or the Web new-session action inherit the current session's logging preference. `/anon` and `/new false` remain memory-only. New conversations use default capabilities rather than copying the previous agent's permissions.
- Saved-session search matches all space-separated terms. Compacted-session previews use the first assistant text when no earlier text remains.
- Tools with the same storage name share one published sticky message. Tool-attached messages update after results arrive.
- Endpoint and global `maxActive` settings provide defaults for limits enforced per endpoint/model pair, rather than limiting all running agents on an endpoint.
- Loaded skill instructions refresh from the current definition after compaction, when available.

### Removed

- The `note` tool's search, remove, and `only` options. Notes saved by the old tool are not restored.

### Fixed

- Request timeouts include OAuth token refresh, not just the provider request.
- Separate usage lookups have a three-second best-effort limit. A failed lookup no longer replaces the original request error.

## 0.3.0 — 2026-10-26

### Added

- Asynchronous creation through `await Env.open(path, options)` and `await Agent.create(options)`. `env.agentCreate` and `agent.childCreate` also return Promises. Agents borrow their Env; callers close separately owned Envs.
- Asynchronous teardown through `Agent.close()`, `Env.close()`, `Context.close()`, `IO.close()`, and `SettingsStore.close()`. Await these methods for cleanup and persistence.
- `env.settingsFlush()` to wait for settings persistence, and `Env.ready()` to wait for startup settings. `Env.EVENT.SETTINGS_LOADED` reports fresh file reads separately from value changes.
- `context.autocompactMax`, an independent 200,000-token compaction trigger by default; `0` disables it.
- TUI Ctrl-X access to agents and endpoints, plus search across projects, sessions, models, and settings. Project switches retain per-agent drafts; forms use selectable options.
- Web controls to exit after served agents become idle or crash the app. Crash aborts work and signals owned process groups. Under `omd`, Exit is labeled Restart because the supervisor relaunches Web.
- `omd`, the bundled periodic Web/Jobs supervisor. Its children load a fresh login-shell environment.
- GitHub workflow test coverage on Linux and macOS.

### Changed

- **Project identity:** `env.folder` replaces `env.cwd` as the fixed project path. `Env.open(path)` returns a ready Env; independent settings overrides create separately owned Envs.
- **Agent lifecycle:** each Agent owns one conversation for its lifetime. Starting, resuming, or forking a conversation requires a new Agent. Context and Env identities are read-only; constructors reject unknown option keys.
- **Permissions and events:** `agent.can.write` replaces `Agent.safe`; `--safe` remains supported. Agent event constants are Symbols; subscriptions still use `onEvent` and `offEvent`.
- **IO and Context:** `IO.write` accepts a Context instead of a message array. `io.context` identifies it during requests; `Context.dirty` identifies changed entries. Context owns usage snapshots through `context.contextUsage` and `context.planUsage`.
- **Request configuration:** idle IO can be replaced through `agent.io`; `io.cancel()` interrupts without closing. Provider configuration comes from Env, while model, thinking, and request deadlines remain Agent-local. `Agent.send` accepts a user-message string and rejects invalid or closed-agent submissions through its Promise.
- **Imports:** `omoya` and `omoya/agent` load core; `omoya/app` adds `App`. CLI, Markdown, TUI, Web, and GTUI are under App. `App.Web.serve` replaces the former server alias; session and protocol internals are no longer exposed. See [API.md](API.md) for signatures.
- **Settings format:** executable roots and extension selections use `path/name: boolean` maps. Legacy arrays fail with migration guidance. Trusted extension roots replace `providerPaths`.
- **Child environments:** `settings.env` replaces allow/refuse lists. Inherited variable names containing `KEY`, `TOKEN`, `AUTH`, `OAUTH`, `PASSWORD`, `PASS`, or `SECRET` are withheld from tool/MCP children by default. `settings.env[name] = true` passes a variable through.
- Env settings merge shared user settings, discovered endpoints, and project overrides by source. Nested objects merge by key; arrays replace. Changes use coalesced atomic writes. Equal-value writes neither publish updates nor persist again.
- Settings loading uses cached snapshots and bounded background work to reduce main-thread stalls. Endpoint and model menus sort alphabetically; disabled endpoints remain visible in settings but cannot be selected.
- Usage reports combine known token and cost counters across retries, with consistent cache and reasoning fields. TUI and Web show Anthropic quotas, Kimi allowances and cent-denominated booster budgets, and OpenAI subscription quotas without duplicate fields. Web keeps context tokens beside the context meter and other plan details in its expandable panel.
- Auto-compaction starts at 40% of the context window by default. Runaway limits carry across compaction.
- Anthropic/Claude requests discard invalid thinking replay data after edits, compaction, or endpoint changes. Mid-conversation system messages retain their positions; models known to reject them are excluded. Claude generation 5+ uses adaptive thinking by default and displays the available summary rather than raw reasoning.
- `resource` can list and read reachable projects without `can.request`; copying still requires write permission. Omitting `path` selects the root. Folders and globs list automatically unless `target` requests a copy.
- `resource.target` works with `list`, preserves exact bytes, supports renamed copies, and creates parent folders. Destination collisions use a numbered folder; path and symlink protections are unchanged.
- Web displays queued tool calls without a running spinner, clearer project headings, and a visible jump-to-oldest control. Local clients can edit pinned-project descriptions without losing model or group metadata. TUI and Web use Agent capabilities for state updates.

### Removed

- `Env.create`, `Env.use`, and `Agent.open`; use `Env.open` and `Agent.create` instead.
- In-place Agent context methods, `reseat`, public loop policy, deprecated wrappers, and unused CLI aliases.
- The proposed `om --daemon` and `om-jobs daemon foreground` interfaces, superseded by `omd`.

### Fixed

- Tool-supplied system guidance is appended after the full tool batch, preventing Claude rejections when skills load together. Claude requests respect Anthropic's four-cache-breakpoint limit.
- Web theme previews no longer reset after unrelated settings updates.
- TUI modal keys take priority over composer completion. Menus truncate long labels at row edges instead of obscuring actions.
- Unsupported `--max-turns`, `--max-tool-calls`, and `--tool-async` flags fail explicitly.

## 0.2.3 — 2026-10-08

### Browser workspace and agent workflows

- The Web app displays streamed thinking, tool output, and inline images. Copying a selection preserves Markdown, including lists and task lists.
- `bash` can start a background command; use `process` to inspect its output or stop it. `worker-status` now includes the commands workers accept. Trusted extension packages can register lifecycle hooks; the new `visual-check` skill and `web-demo` script support visual review of Web changes.
- HTTP MCP servers can authenticate with OAuth, with sign-in available in the CLI, TUI, and Web app. MCP resources and prompts can be listed and read through the `mcp` tool. Configure tokens through sign-in rather than storing them in project settings.
- Tool-result images are forwarded to model providers that support them.

### One Env per project folder

- **`Env.envs`** maps each absolute project folder to its one open Env (a frozen snapshot per read). The constructor registers an Env and `env.close()` removes it; **a second open Env for the same folder throws**, so look it up first. `env.closed` reports closure, and a closed Env refuses `agentCreate`/`childCreate`. `Env.create` closes its Env when loading fails.
- **`env.cwd` is read-only** (the absolute registry key). `env.name` is the project name: the shortest path suffix no other open Env shares (`fiz/bar/foo` and `faz/bar/foo` when two `foo` folders are open). The web app lists projects by `env.name`; pin records no longer store `name`.
- `Env.use(folder, fn)` runs `fn` with that folder's open Env, creating one when missing and closing it afterwards unless agents joined it. Tools called without an Agent's Env (`skill`, `skill-resource`) use the root folder's Env this way.
- `new Agent()` without `env` reuses the open Env of `process.cwd()`, else creates one that closes with its last Agent (or at once when construction is rejected).
- **Reserved agent names**: the name setter, `agentCreate`, and `childCreate` reject names that read as an address or a privileged identity — exactly `new`, `all`, `everyone`, a chat role (`assistant`, `human`, `model`, `tool`, `function`, `ai`) or the product name, and any name containing `user`, `admin`, `group`, `root`, `sudo`, `system`, `developer`, `owner`, `operator`, `supervisor`, `moderator`, `privilege` or `authori`. Matching ignores case, full-width forms, accents, invisible characters, Cyrillic/Greek look-alike letters and (for contained words) separators. An older session's reserved name is not restored on resume.
- **Resume is confined to the project**: `agent.contextResume(id)` and `new Agent({contextId})` refuse a session recorded in another folder ("resume anywhere" is removed; `contextResume` returns `{id, file}`). `--resume <id>` on the command line still moves to the session's folder before the Env is built.
- Project groups: a pin record may carry `groups: {<name>: true}`. Web Settings › Projects shows each project's groups; its ＋ menu joins or leaves a group or creates one. Joining pins the project. Protocol: `project.group {path, group, member}`; project entries carry `groups`.
- With several projects visible, the web sidebar lists running agents (with their linked children) under collapsible per-project headings, sorted alphabetically, with agent counts; a heading animates and shows ⏳ before its count while any of its agents works (⚠️ when one is disconnected). Agent rows show bare names. The palette names agents `<project>/<agent>`, and so does the terminal UI agent menu, which now lists the agents of every open Env grouped by project.
- **Web group views**: `/group:<group>/` shows the agents and saved sessions of a group's served projects (a project whose URL is the same path wins; an unknown or empty group answers 404). The project menu opens the all-projects view, each group's view, or the current project; group members switch in place, other projects open their own URL. Viewers of a project that leaves the group move to another member (else to `/`). Group names cannot contain `/`. Protocol: `scope` "group" with `group`.
- Web add agent (＋): with several projects in view, the picker asks for the project first, then lists that project's models (a single project goes straight to models). Protocol: `session.add {project?}` moves the view to the new agent in that project; project entries carry `models`.
- Web saved sessions: the filter always shows; multi-project views list every shown project's saved sessions in alphabetical, collapsible per-project sections with counts (also with one project); resume, rename and delete act in the owning project. `/session-resume <id>` reaches a saved session of any open project: in place when the view shows that project, else by opening the project's URL with `?resume=<id>` (new `navigate {url}` packet); completion lists the viewed project's sessions.
- Fixed: long top-bar project menus could flip above the viewport and become inaccessible. Pop-up menus now use the roomier side when needed and scroll within the available height.
- Fixed: web pop-up menus opened from a modal dialog (Settings) rendered behind it and could not be clicked.
- Fixed: web selection copy failed for lists and other block sequences, copying the displayed text instead of the original Markdown.

### Pinned projects in the web app

- Settings › Projects lists every served project. On local connections, 📌 pins or unpins a project and × stops serving it. Removing a project unpins it and closes its idle agents; saved sessions stay on disk. Removal is refused while its agents are working, and the last project cannot be removed. Viewers of a removed project move to another project; a removed project's own URL redirects to the root view.
- Pinned projects are saved to `projects.json` in the user settings folder as `projects.<folder> = {models: {"<endpoint>/<model>": <timestamp>}}`. Every `om --serve` start serves them. Project settings cannot pin projects.
- A pinned project remembers its own recent models (up to 8). A new session there starts on its newest available model before falling back to the global last-model memory. `ModelInfo` gains `projectLastUsed`.
- Settings schema entries may name a `file`: writes to that key always persist there. `projects` uses this.
- Protocol: `project.pin {path, pinned}` and `project.remove {path}` are new client packets, and the server sends `project.removed {url}` to viewers of a removed project. Project entries carry `pinned`. `canAddProject` is renamed `canManageProjects`.

### Disable endpoints; edit max active from settings

- `providers.<endpoint>.disabled: true` switches an endpoint off without signing out (for example, while its token budget is depleted). Its models leave menus, completions, and last-model selection. New agents and workers cannot use it, and open agents refuse their next request. `env.models(true)` still lists its pairs with `disabled: true`, and sign-out still reaches it.
- Both apps edit endpoint settings: the terminal UI menu (`^X` › Endpoints) and the web Settings › Endpoints section switch an endpoint on or off and set `maxActive` for an endpoint or a single model. Leave `maxActive` unset to inherit; 0 excludes. Each change persists only that settings path. `CLI.endpointPolicies(env)` and `CLI.endpointPolicySet(env, selector, change)` serve both apps. The web protocol adds `endpoint.policy {selector, change}`, and `endpoints` packets carry `policies`.
- Fixed: a per-model preference such as `providers.<endpoint>.models.<model>.maxActive` replaced that model's catalog metadata (context window, thinking modes) instead of merging with it.

### Web app shows its project

- The web app shows `📁 project / agent` in the header and starts tab titles with the project name. The project menu lists served folders and lets local clients add an existing absolute directory (or `~/…` / `~`, expanded on the server; `~user/` is refused); switching navigates to its project URL. Settings ends with the full project path. `hello` and `projects` carry project entries and `canManageProjects`; `project.add {path}` replies with `project.added {url}`.
- The tool-access chip and setting read `Read/Write` (was `Read/write`) in both the web app and the terminal UI.

### Saving read results moved to `read`

- `read` gains `target`: it saves the selected file, listing, or search report to a project file instead of returning it to the model. Use it for copies and saved reports. **`write.source` is removed**: use `read({ path: "notes.md", target: "copy.md" })` instead of `write({ path: "copy.md", source: { path: "notes.md" } })`. `target` is refused in safe mode and never runs in parallel with other tool calls. `write` now takes text `content` only, and `content` is required.

- `read.target` no longer inherits the preview's default 100-result limit or long-line excerpts. Omit `limit` to save all selected results within host budgets; explicit limits/ranges still apply. Oversized or unreadable search inputs now refuse the save rather than leave a partial report. Budget exhaustion leaves existing destinations unchanged.

- Shorter `read` and `write` tool descriptions: together their schemas are less than half their previous size, leaving more context for the conversation. The `read` and `skill-resource` descriptions say saving is available only when the `write` tool is available.

- Fixed: tools loaded from tool folders lost their read-only classification, so a `skill-resource` call saving a `target` could run in parallel with reads. Such calls now run in order.

### MCP over HTTP

- `mcp.<name>` settings accept a `url` for Streamable HTTP servers, next to stdio `command`. Optional `headers` expand `${VAR}` from the filtered environment; an unset variable is a connection error. Both the current stateless protocol and the earlier session-based protocol are supported. URLs must use https, or http on a loopback host.

- MCP connection status is reliable: idle servers are no longer reported as unavailable, and status updates when a server connects, fails, or exits. Cancelling a call cancels only that request instead of stopping the shared server. Changing MCP settings closes outdated servers.

- Stdio MCP servers start in the project folder, so relative commands and arguments resolve against it.

### Safer Web and agent boundaries

- The Web server answers only requests addressed to this machine's names on its port, which blocks DNS-rebinding pages from driving the local agent. LAN use with `--host 0.0.0.0` still works.

- An agent's writes (`write`, `edit`, saved targets, and the shell write sandbox) stay inside its Agent folder; reads can still reach the project. A worker inherits its leader's folder when none is given and cannot move outside it.

- File tools accept absolute paths inside the project; tool output shows them relative to the Agent folder.

### Fixes

- Binary image reads no longer truncate images at the 64 KiB text-output budget. Complete images use the host's `read.fileBytes` budget; partial or over-budget images return a notice instead of invalid image data.

- Anthropic/Claude, OpenAI, and Kimi reject unsupported image formats before sending, with a conversion instruction.

- Copying a selection in Web gives Markdown again, including task lists and selections spanning several messages.

- Kimi thinking models receive their earlier reasoning back as `reasoning_content`, as Moonshot requires across tool loops and turns.

## 0.2.2 — 2026-10-05

### Clearer tools, quicker reads

- Improved tool names, descriptions, and schemas so models can choose arguments more reliably across providers. The `write` tool now calls its read-query input `source`, not `read`: use `write({ path, source: { path: "notes.md" } })`. The old input name is no longer accepted. Built-in schemas avoid constructs some providers do not support; runtime validation still accepts the documented input forms.

- Filtered folder reads skip files that cannot match before checking their metadata. Search uses one isolated worker per query and avoids indexing files with no matches.

### Better Web and worker experience

- Web displays user messages as Markdown. Tool display output, including edit diffs, remains visible on collapsed cards and after a session reload.

- Worker creation checks every assigned subfolder before creating a batch. An invalid folder no longer leaves a partly created team. Each worker uses its assigned folder for file tools and sandboxing.

## 0.2.1 — 2026-10-04

### Easier context and tool workflows

- The `read` tool now groups line, character, byte, and search options. Negative range indexes count from the end; folder queries support inclusion, exclusion, result limits, and offsets. Ignore filtering is opt-in with `ignore: true`, and symlinks are not followed. Queries have scan, time, and output limits, so a stopped scan is marked incomplete rather than presented as a full result.

- `write` gained a read-query input for saving a selected file, listing, or search result without sending the content through the model. At the time of this release, the input was called `read`; **0.2.2 renames it to `source`**. `write` accepts this input or `content`, not both, and leaves the destination unchanged if the query fails or is incomplete.

- Skills can be activated together by name. Unknown names fail the request without partly activating it; already active skills are not injected again. Activation survives compaction, forks, and resumed sessions. `skill-resource` can list resource names, read a resource, or save its exact bytes to a new project file without activating the skill.

- Generated API documentation now includes public fields, namespace statics, and property accessors. Context construction copies seed messages, so forks do not share message objects; child cleanup and worker bootstrap were also tightened.

### Update library integrations

**These library changes have no compatibility aliases.** See [API.md](API.md) for the full signatures.

- Set single-value Agent, Context, and IO controls through properties rather than `*Set()` methods—for example, `agent.model = selector`. Keyed methods such as `IO.settingsSet(key, value)` remain. Set the model on the Agent instead of passing model or endpoint overrides to `Agent.run`; `io.model` changes only while idle and within its endpoint. The removed `modelAccess` and endpoint local/remote classification have no replacements; authentication storage scopes have not changed.

- Use `await agent.tools` to inspect the current model-facing tool descriptors instead of `Agent.toolCallable(name)`. `Agent.toolContext` is no longer public. TUI and Web show tools in a read-only block without adding them to the conversation history.

- Same-named skill definitions now replace, rather than append to, lower layers. To retain an earlier definition, include `{{skill-name}}` explicitly; use `{{skill-name[L1-L2]}}` for a line range.

- Replace `/team` with `/task` for delegation or `/author` for sourced document work.

## 0.2.0 — 2026-10-02

### More capable interfaces and more reliable requests

- Use the expanded `om --serve` Web app for command-palette navigation, theme previews, endpoint sign-in, and session and context editing. Web and TUI both expose model, thinking, safety, and logging controls. The TUI adds a block-oriented transcript, context gauge, highlighted code fences, and a turn-activity footer. Both share themes but save their selections independently.

- Search and fetch can use provider-hosted tools when available, then fall back to MCP or local backends. OpenAI, Anthropic, and Kimi API-key providers were tested. Disable provider web access for either tool at global, endpoint, or model scope. Web backends have bounded connection and response times; debug output identifies the backend used. Kimi's direct fetch returns extracted text and images, not preserved hyperlinks. Claude Pro/Max OAuth users must sign in again: its provider changed from `anthropic-claude` to `claude`. Anthropic may restrict subscription-quota use with third-party harnesses; the Anthropic API-key provider is unchanged.

- Read-only tools marked `safe: true` can run in parallel, up to `tools.concurrency` (default 3). Mutating calls remain sequential barriers, and results keep their call order. Mutating calls no longer overlap through `toolCall.async`.

- Failed or partial provider responses remain visible on the assistant message. A failed *last* message is retracted on the next request so the agent can retry; a user reply preserves it. Empty or reasoning-only answers and incomplete OpenAI responses no longer silently end a turn. Rate-limit responses with retry delays schedule a continuation rather than an immediate hidden retry.

- Install trusted extension packages through the user settings folder's `settings.json` to add settings, themes, providers, tools, skills, and prompts. Extensions load after Omoya's package and before user settings; project settings cannot install more extensions. Provider and tool extensions run code with host access, so install only packages you trust and restart after changing them.

### Daily-use fixes

- Model discovery retries empty or timed-out startup probes in the background; Codex uses its authenticated catalog. Recent selection remembers up to eight endpoint/model pairs and skips unavailable endpoints when restoring. The context gauge caches its window registry, with offline fallbacks, instead of repeatedly downloading it or delaying the first request.

- Kimi attachments are cached per IO instance, and provider content keeps text, thinking, and tool calls in order. Kimi streamed tool-call arguments were fixed. Dynamic endpoints track changes without saving credentials; resumed sessions restore agent settings unless an explicit launch model overrides them. Logging can be enabled on an existing unlogged conversation without losing its messages.

- Scheduled jobs now run in-process; stopping the daemon cancels the active job. Errors and warnings appear in readable `ai-jobs/errors/YYYY-MM-DD.md` records, and `om-jobs` prints concise results.

- Safe mode blocks unsafe tools inherited from a parent or required by sandbox policy, while newly registered read-only tools remain available. Untrusted tool output cannot inject terminal control sequences into TUI or Web. Fixed a TUI context-edit crash and Web question and agent-state display problems after reload. The website gained a refreshed homepage and a generated 404 page.

### Update library integrations

**The 0.2.0 library and provider changes have no compatibility aliases.** The items below name the main migrations; [API.md](API.md) and [API-schema.md](API-schema.md) document current methods and settings.

- **Presentation:** Import `App.TUI`, `App.Web`, `App.GTUI`, or `App.Markdown` instead of top-level presentation exports. `omoya/app` exports core, `CLI`, and `App`; the old `lib/tui.js`, `lib/web.js`, and `lib/markdown.js` entry points are gone.

- **Context and sessions:** Each Agent owns `agent.context`. Use Context methods to read and edit messages; logging and naming also belong to Context. An omitted or false `contextId` creates memory-only context. Replace `session`/`sessionSave` with `contextId`/`contextSave`, and `newSession`/`resumeSession`/`fork` with `contextNew`/`contextResume`/`contextFork`. File operations move to `Context.list`, `listAsync`, `latest`, `resume`, `renameById`, and `deleteById`. CLI labels still say “session.” Session storage is `env.settings.sessions`, not `sessionsDir` or the Agent's `sessionDir` option.

- **Agent methods and events:** Agent setters use noun-first names such as `modelSet` and `safeSet`; `enqueue`/`enqueueFile`/`drainPending` become `pendingAdd`/`pendingAddFile`/`pendingDrain`, `compact` becomes `contextCompact`, and `createChild` becomes `childCreate`. Edit messages through `agent.context`, not Agent pass-throughs. Request events are `REQUEST_START`, `REQUEST_DONE`, and `REQUEST_ERROR` per provider request. Tool-call events use `tool_call_start`/`delta`/`end`; third-party providers must emit the new names.

- **Env and settings:** `Env` owns settings, endpoint discovery, login, tools, and MCP servers. `env.settings` is a live view: changing a key persists that change to its owning layer. `Env.extend({ methods, getters, events, settings })` installs Agent-owned Env members. Agent membership events are `AGENT_ADDED` and `AGENT_REMOVED`; listen on agents for request events. The former endpoint-keyed members, raw internal fields, provider-kit statics, and manual refresh/save controls are removed. MCP tools appear only while servers are configured; project settings cannot set `mcp`.

- **Models and login:** `env.models(secret)` returns a Map keyed by `endpoint/model`, including capabilities and agent capacity. It fills in the background; use `Env.EVENT.MODELS_CHANGED` to refresh displays. `env.login(name, { provider, url, token|auth }, { scope, verify })` leaves no saved login after a failed test or verification; without `scope`, login is memory-only.

- **Tools and safe mode:** Pass safety to `env.tools(safe, selector)` or `toolCall` through `context.safe`; `env.safe` and `env.safeEnv` are removed. The selected provider's web tools can take precedence over global tools. Tool status uses `context.statusSet(info)`. Skills and prompts come from `env.skills()` and `env.prompts()`; MCP servers are also Env tool sources.

- **IO and providers:** Use `IO.close()` instead of `kill()`; `settingsSet`, `modelCurrent`, `contextUsageSet`, `planUsageSet`, and `IO.timeoutsResolve` replace the older method names. Context data helpers use noun-first names such as `messageUser` and `contentText`; `Context.contentIndexer()` provides shared block numbering. Providers import only Context and the namespace foundation. Provider errors carry `kind` or `status`; tool opt-outs use global, endpoint, or model settings.

- **Jobs:** The public surface is `init`, `disable`, `status`, `run`, `daemonRun`, `schedule`, `validate`, and `JobsError`. `Jobs.run` returns `{ outcomes, errors, warnings, log }`; the full scan stays on disk. `daemonRun` resolves without a result.

- **Policy and compaction:** `context.cap`/`context.turn` replace the old guard keys; `retry.attempts`/`retry.base`/`retry.max` replace the old retry keys. Agents resolve policy when created and when selecting a different model; other settings edits apply to the next Agent. Optional `settings.context.autocompact` defaults off; `true` compacts at 65% of the context window, while a fraction or percentage sets another threshold. It compacts before a provider request, preserves unanswered messages, and leaves context intact if compaction fails. Global, endpoint, and model context settings can override each other per key.

- **Sandbox helpers:** `Sandbox.osKind()`, `Sandbox.osAvailable()`, and `Sandbox.osWrap()` replace the Env statics. Duration parsing lives in `lib/util.js`.

## 0.1.1 — 2026-09-25

- Find the right way to start faster: the rewritten README and homepage include a `bunx` quickstart and runnable examples for the TUI, JSONL CLIs, embedded library, Web app, scheduled jobs, and direct tool commands.

- Fixed invalid model selection across CLI and Web, the TUI login overlay at startup, and Kimi message ordering and notice selection. Improved the tools, docs, and both interfaces.

- The npm package now includes keywords, a linked README logo, and this changelog. Release checks passed 1,838 tests and 25 website checks.

## 0.1.0 — 2026-09-23

- Initial public release: use a transparent Bun AI agent harness through a TUI, JSONL agent/IO CLIs, or an embedded library. Includes provider plugins, direct tool commands, scheduled jobs, and project-scoped memory.
