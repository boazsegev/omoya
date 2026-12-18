// Moving agents under a parent from the terminal menus.
import { expect, test } from "bun:test";
import { Agent } from "../lib/agent.js";
import { agentTreeRows } from "../lib/app/tui/menu-sources.js";
import { createAccessController } from "../lib/app/tui/access-controller.js";
import { buildAccessRoot } from "../lib/app/tui/access-menu.js";
import { openMenu } from "../lib/app/tui/overlay-controller.js";
import { testEnv } from "./fakes.js";

test("the parent picker moves an agent; a link between projects asks first; refusals stay visible", async () => {
  const env = await testEnv(), other = await testEnv();
  const lead = await Agent.create({ env, name: "lead" });
  const writer = await Agent.create({ env, name: "writer" });
  const law = await Agent.create({ env: other, name: "law" });
  let viewed = writer;
  const getOptions = () => ({ agent: viewed, currentEnv: viewed.env, projects: [], savedSessions: [],
    agents: agentTreeRows([lead, writer, law]).map(({ agent, depth }) => ({ agent, depth, name: `${agent.env.name}/${agent.name}` })) });
  const controller = createAccessController({ workspace: {}, getAgent: () => viewed, getEnv: () => viewed.env, getOptions });
  const top = (model) => model.overlay.stack.at(-1);
  const open = () => {
    let model = { overlay: openMenu("Menu", buildAccessRoot(getOptions()), { type: "master" }) };
    for (const type of ["access.settings.agent", "access.agent.parent"]) model = controller.resolve(model, top(model).items.find((row) => row.value?.type === type).value).model;
    return model;
  };
  const choose = (model, parent) => controller.resolve(model, top(model).items.find((row) => row.value?.type === "access.agent.parent.set" && row.value.parent === parent).value);
  try {
    let model = choose(open(), lead).model;
    expect(writer.parent).toBe(lead);
    expect(top(model).title).toBe("Agent settings");
    expect(top(model).items.find((row) => row.value?.type === "access.agent.parent").note).toBe(`${env.name}/lead`);

    viewed = law;
    const asked = choose(open(), writer);
    expect(law.parent).toBeUndefined();
    expect(asked.model.overlay.type).toBe("form");
    expect(asked.model.overlay.details).toContain("saved in both sessions");
    const confirmed = controller.update(asked.model, { type: "key", key: "enter" });
    model = confirmed.model;
    for (const task of confirmed.effects) await task.run({ send: (message) => { model = controller.update(model, message).model; } });
    expect(law.parent).toBe(writer);
    expect(top(model).title).toBe("Agent settings");
    expect(agentTreeRows([law, lead, writer]).map(({ agent, depth }) => [agent, depth])).toEqual([[lead, 0], [writer, 1], [law, 2]]);

    viewed = writer;
    choose(open(), undefined);
    expect(writer.parent).toBeUndefined();
    expect(law.parent).toBe(writer);

    await lead.childCreate({ name: "writer", contextId: false });
    const refused = choose(open(), lead);
    expect(JSON.stringify(refused.model.overlay.errors)).toContain("already has a child named");
    expect(writer.parent).toBeUndefined();
  } finally { await env.close(); await other.close(); }
});
