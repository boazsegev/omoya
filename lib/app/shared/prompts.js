/** Prompt expansion shared by interactive applications. */

/**
 * Expand registered slash prompts at the start of any line in one pass.
 * Prompt bodies are not scanned again; unknown names remain literal.
 * @param {string} text Input text; not mutated.
 * @param {Map<string, {body: string}>} prompts Prompt catalog; not mutated or retained.
 * @returns {string} Expanded text, or the original text when no prompt matches.
 */
export function expandLinePrompts(text, prompts) {
  return text.replace(/^\/{1,2}([^\s/]+)(?=[\t \r\n]|$)(?:[\t ])?/gm, (match, name) => {
    const body = prompts.get(name)?.body;
    if (body === undefined) return match;
    return /[\t ]$/.test(match) ? `${body}\n` : body;
  });
}
