/** Unpublished omission aliases accepted at tool argument boundaries. */
const OMITTED_MODELS = new Set(["", "inherit", "default", "auto", "null", "undefined", "none", "true", "false"]);

/**
 * Normalize tool model omission aliases without mutating inputs.
 * @param {unknown} model Model argument; nullish values and booleans mean omission.
 * @returns {unknown} Trimmed model name, undefined for omission, or unchanged invalid input for runtime validation.
 */
export function normalizeModel(model) {
  if (model === undefined || model === null || typeof model === "boolean") return undefined;
  if (typeof model !== "string") return model;
  const name = model.trim();
  return OMITTED_MODELS.has(name.toLowerCase()) ? undefined : name;
}
