/** Agent status projection. */
import { modelParts } from "../shared/format.js";
import { waitingForUser } from "../host/question-bridge.js";
const display = (value) => (typeof value === "string" || typeof value === "number" ? String(value) : "");
/** Produce the client-facing recursive snapshot of an agent and its state.
 * @param {object} agent - Agent to describe.
 * @param {object|null} active - Currently active agent for the connection.
 * @param {(project: string) => boolean} [visible] - Whether the receiving view shows the project at a path. When given,
 *   each agent carries its own `project` (and `parentProject`), and children of hidden projects are left out.
 * @returns {object} Serializable agent information, including descendants.
 */
export function agentInfo(agent, active, visible) {
  // `state` derives `busy`, never the reverse: a snapshot can be taken in
  // the instant after a disconnect clears (state "idle") but before the
  // run's finally flips `_running`, and the wire must never report the
  // mixed {busy:true, state:"idle"}.
  const state = agent.ioState === "disconnected" ? "disconnected" : agent.busy === true || agent.ioState === "working" ? "working" : "idle";
  const { endpoint, model } = modelParts(agent.model);
  return {
    id: display(agent.name),
    name: display(agent.name),
    endpoint: display(endpoint),
    model: display(model),
    busy: state === "working",
    state,
    waitingForUser: waitingForUser(agent),
    description: display(agent.description),
    toolMessages: agent.toolMessages(),
    parentId: agent.parent ? display(agent.parent.name) : null,
    session: display(agent.context.id),
    logged: agent.context.save,
    active: agent === active,
    ...(visible === undefined ? {} : { project: agent.env.folder, parentProject: agent.parent?.env.folder ?? null,
      ...(agent.folder === agent.env.folder ? {} : { folder: agent.folder }) }), // folder: only when changed
    children: agent.children.filter((child) => visible === undefined || visible(child.env.folder)).map((child) => agentInfo(child, active, visible)),
  };
}
