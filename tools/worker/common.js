import Context from "../../lib/context.js";

export const NOTICE = "<notice>You are a worker recruited by another agent. Perform your assigned task yourself.</notice>\n";
const DELEGATION_UNAVAILABLE = "delegation unavailable, please continue without workers";

/** Gate worker creation on can.delegate, asking the user when undecided. */
export async function requireDelegate(agent, context, details, prompt) {
  if (agent.can.delegate === true) return;
  if (agent.can.interact !== true) throw new Error("tool unavailable");
  if (agent.can.delegate === false || typeof context?.question?.ask !== "function") throw new Error(DELEGATION_UNAVAILABLE);
  const answers = await context.question.ask([{
    question: "Allow this Agent to create workers?",
    header: "Allow Agent to spawn / delegate?",
    details,
    options: [
      { label: "Allow", description: "Allow this Agent to create workers now and later.", ...(prompt ? { preview: { type: "text", title: "Worker prompt", content: prompt } } : {}) },
      { label: "Deny", description: "Deny new workers now and later. Existing workers stay reachable." },
    ],
  }]);
  const answer = answers?.[0];
  if (answer?.labels?.length === 1 && answer.labels[0] === "Allow") { (agent.can.delegate = true); return; }
  if (answer?.labels?.length === 1 && answer.labels[0] === "Deny") (agent.can.delegate = false);
  throw new Error(DELEGATION_UNAVAILABLE);
}

export function requirePrompt(prompt) {
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("Provide a non-empty prompt.");
}

export function workersMatching(agent, names) {
  if (!Array.isArray(names) || !names.length || names.some((name) => typeof name !== "string" || !name.trim())) throw new Error('Provide worker names or ["*"].');
  if (names.includes("*") && names.length !== 1) throw new Error('Use ["*"] alone.');
  const workers = agent.children;
  const selected = new Set();
  for (const name of names) {
    let matches;
    if (name === "*") matches = workers;
    else if (name.startsWith("/") && name.endsWith("/") && name.length > 2) {
      let regex;
      try { regex = new RegExp(name.slice(1, -1)); } catch { throw new Error(`Fix invalid worker pattern: ${name}.`); }
      matches = workers.filter((worker) => regex.test(worker.name));
    } else matches = workers.filter((worker) => worker.name === name);
    if (!matches.length && name !== "*") throw new Error(`No workers match ${JSON.stringify(name)}; use worker-status to see worker names.`);
    for (const worker of matches) selected.add(worker);
  }
  return [...selected];
}

export const targetsSchema = {
  type: "array", minItems: 1,
  items: { type: "string", minLength: 1 },
  description: 'Worker names, /regex/ patterns, or ["*"] for all workers. Use * alone.',
};

/** Submit a prompt without waiting for the worker's turn.
 * @returns {boolean} false when the worker is closing and no longer accepts messages. */
export function send(worker, prompt) {
  if (worker.closeMarked) return false;
  // The worker's own events report a failed run; it must never reject unobserved.
  worker.send(Context.messageUser(prompt)).catch(() => {});
  return true;
}
