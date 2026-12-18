/** Settings pages, in order. The dialog's tabs and the command palette share this list;
 * keywords let the palette find a page by the settings it holds. */
export const SETTINGS_TABS = Object.freeze([
  { id: "agent", label: "Agent & session", keywords: "name model thinking read-only safe tool access delegate request rename logging save folder fork compact clear" },
  { id: "appearance", label: "Appearance", keywords: "theme dark light expand collapse thinking tool cards autocomplete suggestions" },
  { id: "context", label: "Context", keywords: "auto-compaction threshold token limit window guard cap turn runaway" },
  { id: "tools", label: "Tools", keywords: "timeout duration concurrency parallel web search fetch rate limit calls" },
  { id: "models", label: "Models", keywords: "endpoint provider connection sign in out login disable max active request timeout retry attempts delay" },
  { id: "mcp", label: "MCP", keywords: "server connection add remove sign in tools url command" },
  { id: "projects", label: "Projects", keywords: "folder pin group description remove" },
  { id: "app", label: "App", keywords: "exit restart crash delete saved sessions" },
]);
