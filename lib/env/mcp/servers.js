/** Env views lease process-owned MCP entries by name/config/credentials.
 * First connecting Env supplies stdio cwd; distinct credentials/auth stores stay
 * isolated. Static Env.close() closes the clients. No tool-result formatting. */
import { createHash } from "node:crypto";
import { childEnv } from "../../util.js";
import { createClient } from "./client.js";
import { createMcpAuth } from "./oauth.js";

/** Validate only the supported stdio/HTTP server configuration shapes.
 * @returns {string|null} why the configuration is refused; null when valid. */
export function validate(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) return "expected a server configuration object";
  const command = typeof config.command === "string" && config.command.length > 0;
  const urlField = typeof config.url === "string" && config.url.length > 0;
  if (command === urlField) return "exactly one of command or url is required";
  if (command) {
    if (config.args !== undefined && (!Array.isArray(config.args) ||
      !config.args.every((arg) => typeof arg === "string"))) return "args must be strings";
  } else {
    let url;
    try { url = new URL(config.url); } catch { return "url must be a valid https or loopback http URL"; }
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || !["https:", "http:"].includes(url.protocol) ||
      (url.protocol === "http:" && !loopback)) return "url must be https or loopback http (without credentials)";
    if (config.oauth !== undefined && (typeof config.oauth !== "object" || !config.oauth || Array.isArray(config.oauth) ||
      (config.oauth.clientId !== undefined && (typeof config.oauth.clientId !== "string" || !config.oauth.clientId)) ||
      (config.oauth.issuer !== undefined && (typeof config.oauth.issuer !== "string" || !config.oauth.issuer)))) return "oauth must have optional nonempty clientId/issuer strings";
    if (config.oauth?.clientId && !config.oauth.issuer) return "a pre-registered OAuth clientId requires its authorization-server issuer";
    if (config.oauth && Object.keys(config.headers ?? {}).some((key) => key.toLowerCase() === "authorization")) return "OAuth and configured Authorization header cannot be combined";
    if (config.headers !== undefined && (typeof config.headers !== "object" ||
      !config.headers || Array.isArray(config.headers) ||
      Object.values(config.headers).some((value) => typeof value !== "string"))) {
      return "headers must map names to strings";
    }
  }
  return null;
}
/** Resolve header credentials for a pooled identity without exposing values in errors. */
function expandHeaders(config, settings) {
  const env = childEnv(settings, config.env);
  return Object.fromEntries(Object.entries(config.headers ?? {}).map(([header, value]) => {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(header)) throw new Error("MCP header name is invalid");
    const expanded = value.replace(/\$\{([^}]+)\}/g, (_, variable) => {
      if (env[variable] === undefined) throw new Error(`MCP header ${header}: environment variable ${variable} is unset`);
      return env[variable];
    });
    if (!/^[\x09\x20-\x7e]*$/.test(expanded)) throw new Error(`MCP header ${header} has an invalid value`);
    return [header, expanded];
  }));
}
function fingerprint(config) {
  return JSON.stringify(config, (_key, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
}
function duration(config) { return Number.isFinite(config.timeout) && config.timeout > 0 ? config.timeout : 30_000; }
// Process-owned entries; Env registries hold leases, not independent servers.
/** Create the class-owned connection pool. Env instances only hold views. */
export function createServerPool() { return new Map(); }

/** Stop class-owned servers, including entries with no remaining Env views. */
export async function closeServerPool(pool) {
  const entries = [...pool.values()];
  pool.clear();
  const results = await Promise.allSettled(entries.map(async (entry) => {
    entry.owners.clear();
    const client = entry.client;
    try { if (client) await client.close(); }
    finally {
      await entry.pending?.catch(() => {});
      if (entry.client && entry.client !== client) await entry.client.close();
      entry.client = null;
      entry.state = "idle";
    }
  }));
  const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason);
  if (errors.length) throw new AggregateError(errors, "MCP servers failed to close");
}
/** Capture exactly the credentials and auth-store scope that identify this entry. */
function poolIdentity(name, config, env) {
  const credentials = config.url ? expandHeaders(config, env.settings) : childEnv(env.settings, config.env);
  const authScope = { _settingsDir: env._settingsDir, _authEnabled: env._authEnabled };
  const poolKey = createHash("sha256").update(fingerprint({ name, config, credentials,
    authScope: config.oauth ? [authScope._settingsDir, authScope._authEnabled] : null })).digest("hex");
  return { poolKey, credentials, authScope };
}
/** Build an Env view of process-owned MCP connections. First opener supplies cwd. */
export function createServers(env, onChange) {
  const processEntries = env.constructor._mcpPool;
  const entries = new Map();
  let closing = false;
  let closePromise = null;
  const obsolete = new Set();
  const obsoleteErrors = [];
  function trackClose(client) {
    const previous = Promise.resolve().then(() => client.close());
    obsolete.add(previous);
    void previous.then(
      () => obsolete.delete(previous),
      (error) => { obsolete.delete(previous); obsoleteErrors.push(error); },
    );
  }
  function status() {
    return { configured: entries.size,
      connected: [...entries].filter(([, entry]) => !closing && entry.state === "connected" && !entry.client?.closed)
        .map(([name]) => name),
      ...([...entries].some(([, entry]) => entry.auth?.needsLogin) ? { needsSignIn: [...entries].filter(([, entry]) => entry.auth?.needsLogin).map(([name]) => name) } : {}) };
  }
  function notify() { onChange?.(status()); }
  function publish() {
    const listeners = new Set([notify]);
    for (const entry of entries.values()) for (const listener of entry.owners ?? []) listeners.add(listener);
    for (const listener of listeners) listener();
  }
  function release(entry) {
    entry.owners?.delete(notify);
    return false; // Only Env.close() (static) stops class-owned connections.
  }
  /** Reconcile settings; release only this Env's lease on changed servers. */
  function refresh() {
    if (closing) return;
    const raw = env.settings.mcp;
    const configured = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    for (const [name, entry] of entries) {
      let effectiveKey;
      try { if (Object.hasOwn(configured, name) && !validate(configured[name])) effectiveKey = poolIdentity(name, configured[name], env).poolKey; } catch { /* validated at connect */ }
      if (!Object.hasOwn(configured, name) || entry.key !== fingerprint(configured[name]) || entry.poolKey !== effectiveKey || (effectiveKey && processEntries.get(effectiveKey) !== entry)) {
        if (release(entry) && entry.client) {
          trackClose(entry.client);
        }
        entries.delete(name);
      }
    }
    for (const [name, value] of Object.entries(configured)) if (!entries.has(name)) {
      // Settings descendants are live path views. The class pool must retain data,
      // not the originating Env's view, even before the first connection is made.
      const config = JSON.parse(JSON.stringify(value));
      const reason = validate(config);
      let identity = null, credentialError = null;
      try { if (!reason) identity = poolIdentity(name, config, env); }
      catch (error) { credentialError = error; /* connection reports expansion errors */ }
      const sharedKey = identity?.poolKey;
      const shared = sharedKey && processEntries.get(sharedKey);
      if (shared) { shared.owners.add(notify); entries.set(name, shared); continue; }
      const entry = { owners: new Set([notify]), poolKey: sharedKey, config, key: fingerprint(config), state: reason ? "invalid" : "idle",
        credentials: identity?.credentials, credentialError,
        error: reason, client: null, era: null, timeout: duration(config), auth: null };
      if (!reason && config.url && config.oauth) {
        try { entry.auth = createMcpAuth(identity?.authScope ?? { _settingsDir: env._settingsDir, _authEnabled: env._authEnabled }, name, config, publish); }
        catch (error) { entry.state = "invalid"; entry.error = error.message; }
      }
      entries.set(name, entry);
      if (sharedKey) processEntries.set(sharedKey, entry);
    }
    publish();
  }
  /** Connect lazily, sharing the handshake but not a caller's cancellation. */
  async function connect(name, signal) {
    if (closing) throw new Error("MCP servers are closing");
    if (signal?.aborted) throw signal.reason ?? new Error("MCP call cancelled");
    const entry = entries.get(name);
    if (!entry || entry.state === "invalid") throw new Error(entry?.error ?? `Unknown MCP server ${name}`);
    if (entry.auth?.needsLogin) throw new Error(`MCP ${name} needs sign-in; run om --mcp-login ${name}`);
    if (entry.state === "connected" && !entry.client?.closed) return entry.client;
    if (!entry.pending) {
      entry.state = "connecting";
      publish();
      entry.pending = (async () => {
        try {
          if (entry.credentialError) throw entry.credentialError;
          // Reconnect with the same credentials as the pool key. A settings or
          // ambient credential change takes effect only via refresh/new identity.
          // OAuth bearer rotation remains owned by the retained auth controller.
          const config = entry.config.url
            ? { ...entry.config, timeout: entry.timeout, headers: entry.credentials, oauth: entry.auth }
            : { ...entry.config, timeout: entry.timeout, cwd: env.folder, env: entry.credentials };
          const client = entry.client && !entry.client.closed ? entry.client : createClient(name, config, entry.era);
          entry.client = client;
          client.onClose((reason) => {
            if (entry.client !== client) return;
            entry.state = "failed";
            entry.error = reason;
            publish();
          });
          await client.connect();
          if (!entry.owners.size) throw new Error("MCP servers are closing");
          if (client.closed) throw new Error(entry.error ?? "MCP connection closed");
          entry.era = client.era;
          entry.state = "connected";
          entry.error = null;
          publish();
          return client;
        } catch (error) {
          if (entry.owners.size && entry.client) {
            trackClose(entry.client);
          }
          if (!entry.owners.size) throw error;
          if (entry.auth?.challenged(error)) {
            entry.state = "needs-sign-in";
            entry.error = null;
          } else {
            entry.state = "failed";
            entry.error = error.message;
          }
          publish();
          throw error;
        } finally { entry.pending = null; }
      })();
    }
    if (!signal) return entry.pending;
    if (signal.aborted) throw signal.reason ?? new Error("MCP call cancelled");
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason ?? new Error("MCP call cancelled"));
      signal.addEventListener("abort", abort, { once: true });
      entry.pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }
  /** Mark a broken HTTP connection failed; a later use creates a fresh probe. */
  function failure(name, client, error, signal) {
    if (!client?.transport.cancelsByClose || !error?.transportFailure || signal?.aborted) return;
    const entry = entries.get(name);
    if (!entry || entry.client !== client) return;
    entry.client = null;
    trackClose(client);
    entry.state = "failed";
    entry.error = error.message;
    publish();
  }
  /** Release this Env view; class-owned connections remain available. */
  async function closeAll() {
    if (closePromise) return closePromise;
    closing = true;
    closePromise = (async () => {
      const earlier = [...obsolete];
      for (const entry of entries.values()) release(entry);
      entries.clear();
      publish();
      const results = await Promise.allSettled(earlier);
      const errors = [...obsoleteErrors, ...results.filter((result) => result.status === "rejected").map((result) => result.reason)];
      if (errors.length) throw errors.length === 1 ? errors[0] : new AggregateError(errors, "MCP servers failed to close");
    })();
    return closePromise;
  }
  async function login(name, options) {
    const entry = entries.get(name);
    if (!entry?.auth) throw new Error(`MCP ${name} has no configured OAuth`);
    const result = await entry.auth.login(options);
    entry.state = "idle"; entry.error = null;
    const previous = entry.client; entry.client = null;
    if (previous) await previous.close();
    publish(); return result;
  }
  function paste(input) {
    for (const entry of entries.values()) if (entry.auth?.paste(input)) return true;
    return false;
  }
  function authFailure(name, error) {
    const entry = entries.get(name);
    if (!entry?.auth?.challenged(error)) return false;
    entry.state = "needs-sign-in"; entry.error = null; publish(); return true;
  }
  return { entries, refresh, connect, closeAll, failure, status, login, paste, authFailure,
    timeout: (name) => entries.get(name)?.timeout ?? 30_000 };
}
