import { expect, test } from "bun:test";
import { Agent } from "../lib/agent.js";
import { workersMatching } from "../tools/worker/common.js";
import { testEnv } from "./fakes.js";

for (const direction of ["agent", "session"]) {
  for (const state of ["unnamed", "matching", "different"]) {
    test(`${direction} rename couples ${state} names only when linked`, async () => {
      const env = await testEnv();
      const agent = await Agent.create({ env, contextId: state === "different" ? "before" : false, ...(state === "different" ? { name: "independent" } : {}) });
      try {
        if (state === "matching") {
          agent.context.rename("before");
          agent.name = state === "matching" ? "before" : "independent";
        }
        const oldAgent = agent.name;
        const oldSession = agent.context.name;
        if (direction === "agent") agent.name = "after";
        else agent.context.rename("after");
        expect(agent.name).toBe(direction === "agent" || state !== "different" ? "after" : oldAgent);
        expect(agent.context.name).toBe(direction === "session" || state !== "different" ? "after" : oldSession);
      } finally {
        await agent.close();
        await env.close();
      }
    });
  }
}

test("session rename collision preserves sibling Agent identities and exact worker targets", async () => {
  const env = await testEnv();
  const boss = await Agent.create({ env, name: "boss", contextId: false });
  const alpha = await Agent.create({ env, parent: boss, name: "alpha", contextId: false });
  const beta = await Agent.create({ env, parent: boss, name: "beta", contextId: false });
  try {
    alpha.context.rename("alpha");
    const alphaContext = alpha.context;
    const betaContext = beta.context;
    const alphaUuid = alpha.context.uuid;
    const betaUuid = beta.context.uuid;

    const renames = [];
    const offRename = alpha.context.onRename((event) => renames.push({ ...event, agentName: alpha.name }));
    let result;
    try { result = alpha.context.rename("beta"); }
    finally { offRename(); }
    expect(result).toEqual({ id: "beta", file: alpha.context.file });
    expect(renames).toEqual([{ previous: "alpha", name: "beta", agentName: "alpha" }]);

    expect(alpha.name).toBe("alpha");
    expect(beta.name).toBe("beta");
    expect(alpha.context).toBe(alphaContext);
    expect(beta.context).toBe(betaContext);
    expect(alpha.context.uuid).toBe(alphaUuid);
    expect(beta.context.uuid).toBe(betaUuid);
    expect(alpha.context.name).toBe("beta");
    expect(beta.context.name).toBeUndefined();
    expect(alpha.parent).toBe(boss);
    expect(beta.parent).toBe(boss);
    expect(new Set(boss.children)).toEqual(new Set([alpha, beta]));
    expect(workersMatching(boss, ["alpha"])).toEqual([alpha]);
    expect(workersMatching(boss, ["beta"])).toEqual([beta]);
    expect(new Set(workersMatching(boss, ["*"]))).toEqual(new Set([alpha, beta]));

    alpha.context.rename("gamma");
    expect(alpha.name).toBe("alpha");
    expect(alpha.context.name).toBe("gamma");
    expect(() => { alpha.name = "beta"; }).toThrow(/already named/);
    expect(alpha.name).toBe("alpha");
    expect(alpha.context.name).toBe("gamma");
  } finally {
    await alpha.close();
    await beta.close();
    await boss.close();
    await env.close();
  }
});

for (const { title, initial, next, expected, direction = "session" } of [
  { title: "same linked session name does not collide with itself", initial: "alpha", next: "alpha", expected: "alpha" },
  { title: "same linked Agent name does not collide with itself", initial: "alpha", next: "alpha", expected: "alpha", direction: "agent" },
  { title: "safe linked session rename preserves sibling targetability", initial: "alpha", next: "gamma", expected: "gamma" },
  { title: "safe linked Agent rename preserves sibling targetability", initial: "alpha", next: "gamma", expected: "gamma", direction: "agent" },
  { title: "reserved session name does not propagate to its linked Agent", initial: "alpha", next: "new", expected: "alpha" },
  { title: "independent session rename may use a sibling Agent name", initial: "notes", next: "beta", expected: "alpha" },
]) {
  test(title, async () => {
    const env = await testEnv();
    const boss = await Agent.create({ env, name: "boss", contextId: false });
    const alpha = await Agent.create({ env, parent: boss, name: "alpha", contextId: false });
    const beta = await Agent.create({ env, parent: boss, name: "beta", contextId: false });
    try {
      alpha.context.rename(initial);
      const renames = [];
      const offRename = alpha.context.onRename((event) => renames.push(event));
      try {
        if (direction === "agent") alpha.name = next;
        else expect(alpha.context.rename(next)).toEqual({ id: next, file: alpha.context.file });
      } finally { offRename(); }
      expect(renames).toEqual([{ previous: initial, name: next }]);
      expect(alpha.context.id).toBe(next);
      expect(alpha.context.name).toBe(next);
      expect(alpha.name).toBe(expected);
      expect(beta.name).toBe("beta");
      expect(workersMatching(boss, [expected])).toEqual([alpha]);
      expect(workersMatching(boss, ["beta"])).toEqual([beta]);
    } finally {
      await alpha.close();
      await beta.close();
      await boss.close();
      await env.close();
    }
  });
}

test("session rename uses current siblings after a cross-project move", async () => {
  const env = await testEnv();
  const otherEnv = await testEnv();
  const first = await Agent.create({ env, name: "first", contextId: false });
  const second = await Agent.create({ env: otherEnv, name: "second", contextId: false });
  const alpha = await Agent.create({ env, parent: first, name: "alpha", contextId: false });
  const beta = await Agent.create({ env: otherEnv, parent: second, name: "beta", contextId: false });
  try {
    alpha.context.rename("alpha");
    second.childAdd(alpha);
    expect(first.children).toEqual([]);
    expect(alpha.env).toBe(env);
    expect(alpha.context.rename("beta")).toEqual({ id: "beta", file: alpha.context.file });
    expect(alpha.name).toBe("alpha");
    expect(workersMatching(second, ["alpha"])).toEqual([alpha]);
    expect(workersMatching(second, ["beta"])).toEqual([beta]);

    first.childAdd(alpha);
    alpha.context.rename("alpha");
    alpha.context.rename("beta");
    expect(alpha.name).toBe("beta");
    expect(workersMatching(first, ["beta"])).toEqual([alpha]);
    expect(workersMatching(second, ["beta"])).toEqual([beta]);
  } finally {
    await alpha.close();
    await beta.close();
    await first.close();
    await second.close();
    await env.close();
    await otherEnv.close();
  }
});

for (const continuations of [0, 2]) {
  test(`agent rename names an automatically labelled session after ${continuations} continuations`, async () => {
    const { scriptedIO, TEXT, USER } = await import("./fakes.js");
    const { mkdtempSync } = await import("node:fs");
    const env = await testEnv({ sessions: mkdtempSync("./ai-tmp/session-names-") });
    const agent = await Agent.create({ env, contextId: crypto.randomUUID(), model: "p/m", context: [USER("automatic label")],
      createIO: () => scriptedIO([[...TEXT(0, "summary"), { type: "done" }]]) });
    try {
      await agent.context.flush();
      expect(agent.context.name).toBeTruthy();
      for (let i = 0; i < continuations; i++) await agent.compact();
      const { Context } = await import("../lib/context.js");
      agent.context.flush();
      const resumed = Context.resume({ id: agent.context.id, dir: agent.context.dir });
      expect(resumed.automaticName).toBe(true);
      await resumed.close();
      agent.name = "chosen";
      expect(agent.context.name).toBe("chosen");
      expect(agent.context.id).toBe("chosen");
    } finally {
      await agent.close();
      await env.close();
    }
  });
}
