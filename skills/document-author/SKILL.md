---
name: document-author
description: "This skill should be used when authoring or rewriting a human-language document that exceeds 2000 words, or references at least 10 sources."
---

# Design, Coauthor, and Verify Documents

Design and challenge before drafting; coauthor, critique, repair, and reader-test with workers. Release only after compliance checks pass, preserving evidence, decisions, and worker sessions.

## 1. Design and challenge the document

- Clarify purpose, audience, and scope before research. Define target reader, question/decision, intended understanding/action, and success criteria; separate required positions from evidence-open conclusions. Compare candidate targets/theses for reader value, specificity, evidence, objections, and feasibility; test fixed briefs against alternatives without replacing user intent.
- State a one-sentence thesis (position, scope, significance), or an exploratory question with competing explanations. Identify evidence that could qualify/overturn it; research decisive uncertainties first. Fit conclusions to evidence; ask before changing intent, scope, or an undermined user-required position.
- Save a brief: selected target/thesis and rationale, reader knowledge/objections, outcome, form, citation style, evidence standard, scope limits (dates, jurisdiction), noncritical assumptions, length budget, terminology. For rewrites, preserve the original, inventory claims, and record intended changes.
- Choose the argument strategy: what readers must understand/accept, in what order, and why. Compare structures for connecting evidence to the outcome, not topic coverage alone; integrate counterarguments, uncertainty, and limitations. Map sections to purpose/question, claims, evidence, boundaries, budget, dependencies, and neighbor handoffs. Give each central claim one primary home; cut sections that do not advance the target and check the sequence earns the conclusion without gaps, repetition, or circular reasoning.
- Before any drafting, give a clean-context design-critic worker the brief, map, and evidence. Require rigorous challenge of target, thesis, strategy, and sections; record decisions on every objection and resolve objections through critique/repair cycles. Proceed with a defensible thesis/open inquiry, obtainable evidence, and necessary sections.

## 2. Record evidence and assign workers

- Save to the requested destination, a `drafts` folder (if any) or `ai-research`. Keep brief, sources, authoritative section files, reviews, and assembly/calculation scripts in a companion folder. Track versions, owners, gates, findings, and next actions in the task ledger; reload this skill and records after compaction/handoff.
- Maintain a register: claim ID/text, owning section, dependent claims, source locator, supporting passage/data, access date, and status (supported/contradicted/unsupported/stale). Prefer primary evidence; record contradictions and inaccessible evidence as unverified. Snippets/generated summaries aid discovery, not verification.
- Give research workers bounded questions; require saved evidence, gaps, and short findings. Research directly if unavailable; feed results into the design before dependent prose. Resolve core/uncertain arguments first; write summaries after the body stabilizes.
- Assign section-drafter workers separable sections with stable boundaries/dependencies, one owner/exclusive file each; parallelize dependency-ready sections. Draft simple documents as one section; draft yourself if workers are unavailable or sections inseparable.
- Respect data-sharing permissions for all workers. Worker packet: versioned brief, section purpose/budget, claims/sources, exclusions, upstream outputs, handoffs, output path, checks. Return: draft, evidence coverage, gaps/contradictions, dependency conflicts, neighbor decisions/terms. Workers MUST report design conflicts; resolve centrally and notify affected owners.
- Cite load-bearing claims in text (register only if the form excludes citations); distinguish fact, inference, opinion. Check source identity, links, exact quotations directly or with fact-checker workers; script derived calculations. Flag unsupported claims rather than invent support.

## 3. Apply the independent review protocol

- Apply before merging each section and again to the multi-section whole; one-section documents get one combined gate. Assign at least two clean-context critic workers: one on your model, another provider when available/permitted; otherwise use and disclose a second own-model critic.
- Give critics only brief, versioned draft, and sources. Require independent checks of cited evidence, register-status classification, and prose checks; whole-document review adds argument, structure, consistency, transitions. Findings: severity, location, problem, evidence, proposed fix.
- Record accepted/rejected findings and reasons. Section workers repair accepted findings in authoritative files (repair solo drafts yourself); inspect repairs and assign independent critic workers to recheck changed load-bearing claims. After two failed repair rounds, ask before changing brief or acceptance criteria.

## 4. Integrate and test readers

- Script assembly in outline order. Compare actual argument with target/thesis; check coverage, duplication, contradictions, balance, terminology, transitions before copyediting. Section workers repair substance and confirm integrated meaning; harmonize only after files return. Reassemble and apply the whole-document review protocol.
- Record critical audience questions and expected answers. Give a fresh-context reader-test worker only document/questions, without brief or sources; request answers, ambiguity, assumed background. Compare answers, repair failures, and rerun affected questions. This checks comprehension, not truth.
- On evidence/claim/upstream changes, update register/design and trace dependencies to invalidate affected drafts/reviews. Revisit undermined theses; rerun design critique for thesis/map changes. Notify workers, repair and reassemble; assign affected claim rechecks to independent critic workers. Rerun section gates for changed conclusions/structure and affected whole-document/reader tests.

## 5. Verify Skill Compliance Before Releasing

Record pass/fail/blocked with artifact/version evidence for each test:
- **Design:** released text meets brief/target/thesis/map and reader outcome; design objections resolved.
- **Evidence:** every load-bearing claim matches its register entry and independent source check; quotations/calculations verified, contradictions disclosed, fact/inference/opinion distinct.
- **Review:** design critique, two-critic gates for sections and whole (one combined two-critic gate for one-section documents), decisions and repair rechecks cover released versions; none stale.
- **Reader:** expected answers met; material ambiguity/comprehension failures repaired and retested.
- **Output:** rebuild from section files matches delivery; references, numbers, quotations, formatting, and unintended changes checked.
- MUST accept only when all required tests pass and no blocking finding remains. Self-review cannot replace independent workers; unavailable workers/evidence block affected tests. Otherwise label incomplete, list unmet criteria, and give next action.
- Keep completed worker sessions available for user inspection; close only at user request. Report document path, test evidence, worker-session references, and limitations.
