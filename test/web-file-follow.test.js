import { expect, test } from "bun:test";

test("files follow project and agent switches while preserving manual selection and folder models", async () => {
  const source = await Bun.file("lib/app/web/public/app/views/shell/files.js").text();
  const state = { projects: [{ path: "a", current: true }, { path: "b", current: false }], agent: null };
  const models = new Map();
  const views = [];
  class FilesView {
    constructor(container, model) {
      Object.assign(this, { container, model, root: { parentElement: container } });
      views.push(this);
    }
    dispose() {}
  }
  const code = source.slice(source.indexOf("export function mountFiles(container)")).replace("export function", "function").replace('new URL("./files.css", import.meta.url).href', '"files.css"');
  const api = new Function("state", "document", "FilesView", "modelFor", "loadExpanded", `
    let currentProject = null, mountedView = null, projectSignature = "", activeProject = null;
    ${code}
    return { mountFiles, select(path) { currentProject = path; } };
  `)(state, { querySelectorAll: () => [{ href: "files.css" }] }, FilesView, (path) => {
    if (!models.has(path)) models.set(path, { project: path });
    return models.get(path);
  }, async () => {});
  const container = {};
  api.mountFiles(container);
  const first = views.at(-1).model;
  expect(first.project).toBe("a");
  state.projects[0].current = false;
  state.projects[1].current = true;
  api.mountFiles(container);
  expect(views.at(-1).model.project).toBe("b");
  state.projects[0].current = true;
  state.projects[1].current = false;
  api.mountFiles(container);
  expect(views.at(-1).model).toBe(first);
  state.agent = { project: "b" };
  api.mountFiles(container);
  expect(views.at(-1).model.project).toBe("b");
  api.select("a");
  api.mountFiles({});
  expect(views.at(-1).model.project).toBe("a");
  api.mountFiles({});
  expect(views.at(-1).model.project).toBe("a");
});
