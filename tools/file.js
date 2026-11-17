/** Published file tools backed by shared inspection and mutation engines. */
import { toolRevision } from "../lib/tool-runtime.js";
const revision = toolRevision();
const { readSettingsSchema } = await import(`./read/read.js?revision=${revision}`);
const { fileDescriptions } = await import(`./file/schema.js?revision=${revision}`);
const { executeFile } = await import(`./file/execute.js?revision=${revision}`);

export function toolDescription() {
  return Object.fromEntries(Object.entries(fileDescriptions()).map(([name, description]) => [name, {
    ...description,
    ...(["file-edit", "file-splice", "file-edit-undo"].includes(name) ? { storage: "edit" } : {}),
    fn: (args, context) => executeFile(name, args, context),
  }]));
}

/** Shared inspection budgets retain their existing settings namespace. */
export function settingsSchema() {
  return readSettingsSchema();
}
