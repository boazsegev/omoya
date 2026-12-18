---
name: programming-api-design
description: "This skill should be used when designing or reviewing local APIs for modules, libraries or functions; not HTTP/REST or OpenAPI. Use before choosing signatures to preserve efficient implementation choices."
---

# API Design

APIs MUST be humanly intuitive, easy to use, hard to misuse and enables efficient implementations.

The programmer shouldn't have to think like the implementation. The implementation should accommodate how the programmer naturally thinks.

## Architecture Before Signatures

- Define the unit's responsibility, invariants, target workload and performance goals. Ask for missing constraints when they could change the architecture or contract.
- Compare plausible architectures before choosing signatures; scale the effort to the decision's impact. Estimate dominant network, disk, memory and CPU costs using bandwidth, latency and operation frequency. Prototype or benchmark when uncertainty could change the choice.
- Choose the most performant architecture for those goals and constraints without unnecessary implementation complexity. Shape the API around its efficient execution: operation granularity, data flow, ownership, lifetimes and concurrency.
- Minimize work imposed by the contract. Enable batching, data locality and buffer reuse where beneficial; avoid forcing unnecessary allocation, copying, synchronization or round trips.
- Expose performance-relevant semantics and limits, not incidental implementation details. Check representative call sites and the resulting cost model before finalizing signatures.

## Units

- Each unit MUST have one responsibility. If describing it needs "and", split it.
- Build features by composing small units. Options may tune one behavior; distinct behaviors MUST have their own functions rather than switching modes inside one.
- Keep one implementation per behavior; reuse it instead of copying logic between units.
- Callers use public contracts only, never another unit's internal state or helpers.

## Contract

- Every public symbol MUST document preconditions, input/output ownership and lifetimes, side effects, idempotency, non-obvious complexity, allocation and blocking. Document each failure's condition, caller action and retry safety.
- Use one error strategy per layer, following the language skill; never mix throwing and result values for the same failure class.
- Separate commands from queries: queries MUST NOT mutate state; retryable commands MUST be idempotent.
- Keep the surface minimal: private by default; export only what callers need.
- Default to safe behavior: least privilege, validated input at the boundary, opaque handles over exposed internals.
- Avoid over-engineering: handle failures relevant to the contract; do not add speculative edge-case machinery. Allocation-failure handling MUST follow the language's contract.
- Specify resource limits and partial-failure semantics where relevant, including which items succeeded in a batch.

## Naming

- Order name parts from general to specific: the thing acted on first, the action last (`<subject><action>`). Nest further subjects the same way (`<module><subject><action>`).
- Use the project's or language's case and separators; preserve word order: `tableBuild`, `table_build`, `table.build`, `note-create`/`note-destroy`.
- Keep names whose form the language or a framework requires, such as constructors, operator hooks and interface methods.

## Signatures

- Functions MUST take 0–3 positional arguments; move optional settings into an options struct or object. Order: subject or context first, required before optional, inputs before outputs, options last.
- Symmetric pairs share names and argument order (`file.read`/`file.write`, `File.open`/`file.close`, `poolInit`/`poolDestroy`).
- Make every call site state its meaning: replace positional flags with named options or separate functions (`docRender(doc, { draft: true })` or `docRenderDraft(doc)`, not `docRender(doc, true, false)`).
- Type modes with checked forms: C/Zig enums, TypeScript literal unions, or documented string sets validated at entry in JavaScript.
- Distinguish adjacent same-type parameters with named fields (`copy({ dst, src })`) or, in typed languages, distinct types (`UserId`/`GroupId`).
- Return the useful value so calls compose; multiple returned values MUST be grouped in a struct.

## Delivery

- For new or revised APIs, provide a brief architecture and cost rationale, signatures with contract comments, and happy-path, error-path and composition examples. Use these examples to check the contract and cost model.
- For reviews, report architecture or contract defects and their caller impact; propose targeted changes rather than replacing the API by default.

## Evolution

- Never add a required parameter, remove a field or narrow accepted input in a published API. Add optional fields with defaults; put new required behavior in a new function.
- Deprecate before removal; state the replacement and removal version.
- Treat added struct fields, enum values and return fields as non-breaking only when callers are documented to tolerate them (zero-initialized structs, `default`/`else` branches).

