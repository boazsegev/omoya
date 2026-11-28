import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { Env } from "../lib/env.js";

test("a pooled OAuth controller retains its configured issuer, client ID and auth-store scope after source removal", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const url = new URL(request.url);
    const origin = url.origin;
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp") return Response.json({
      resource: `${origin}/mcp`, authorization_servers: [origin],
    });
    if (url.pathname === "/.well-known/oauth-authorization-server") return Response.json({
      issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`,
      code_challenge_methods_supported: ["S256"], client_id_metadata_document_supported: true,
    });
    return new Response(null, { status: 404 });
  } });
  const origin = `http://127.0.0.1:${server.port}`;
  const config = { url: `${origin}/mcp`, oauth: { clientId: "retained-client", issuer: origin } };
  const dir = mkdtempSync("./ai-tmp/mcp-pool-oauth-");
  const a = await Env.open(dir, { dir, settingsDir: dir, settings: { mcp: { fixture: config } } });
  let b, other;
  try {
    await a.tools();
    const retained = a._mcpServers.entries.get("fixture");
    a.settings.mcp.fixture.oauth.clientId = "changed-client";
    a.settings.mcp.fixture.oauth.issuer = `${origin}/changed`;
    await a.toolCall("tool-refresh", {});
    a.settings.mcp = {};
    await a.toolCall("tool-refresh", {});
    await a.close();

    const folder = mkdtempSync("./ai-tmp/mcp-pool-oauth-peer-");
    b = await Env.open(folder, { dir: folder, settingsDir: dir, settings: { mcp: { fixture: config } } });
    await b.tools();
    expect(b._mcpServers.entries.get("fixture")).toBe(retained);
    const controller = new AbortController();
    let authorization;
    await expect(b.mcpLogin("fixture", {
      open: () => {}, signal: controller.signal,
      onAuthUrl: (value) => { authorization = new URL(value); controller.abort(); },
    })).rejects.toThrow(/sign-in cancelled/);
    expect(authorization.searchParams.get("client_id")).toBe("retained-client");
    expect(authorization.searchParams.get("resource")).toBe(config.url);

    const otherDir = mkdtempSync("./ai-tmp/mcp-pool-oauth-other-");
    other = await Env.open(otherDir, { dir: otherDir, settingsDir: otherDir, settings: { mcp: { fixture: config } } });
    await other.tools();
    expect(other._mcpServers.entries.get("fixture")).not.toBe(retained);
  } finally {
    try { await a.close(); await b?.close(); await other?.close(); await Env.close(); }
    finally { server.stop(true); }
  }
});
