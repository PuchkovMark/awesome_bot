# Code quality and local conventions

Use these checks when writing and reviewing code, including tests. A request to remove signs of AI-generated code calls for concrete improvements. Style cannot prove authorship. Preserve provenance, license notices and required generated-file markers.

Start with the behavior required by the task. Read a neighboring implementation, the actual callers and an existing test of similar behavior. Prefer the project's vocabulary and established boundaries. A difference earns a finding only when it creates a specific risk, obscures intent, violates a project rule or adds avoidable maintenance work.

| Look for | How to decide |
| --- | --- |
| Generic names, redundant aliases or copies of existing helpers | Trace the value to its consumer. Can the reader identify its meaning, unit, lifetime and scope? Reuse an existing helper only if it has the same semantics. |
| Layers that just forward parameters, speculative extension points, unused flags and dependencies | Identify the variation, invariant or tested boundary each layer protects. Try expressing the current use directly without weakening isolation or error handling. |
| Stale examples, scaffolding, boilerplate comments or explanations addressed to the developer in chat | Keep the reason for an unusual constraint or trade-off. Remove prose that merely restates syntax, misleading claims and placeholders left in a finished path. |
| Blanket catches, speculative defaults, copied guards or casts that bypass checks | Trace a real empty, invalid, denied, cancelled or stale result. Check whether an error becomes a plausible success. Preserve deliberate validation at trust boundaries. |
| Repeated branches with small unexplained differences | Compare targets, role checks and side effects. A copied branch may act on the wrong object. Intentional independent checks can be necessary. |
| Tests that repeat the implementation, assert only that a mock ran or lock in incidental wording | Name the regression that should make the test fail. Verify the visible result, persisted state or absence of an unintended effect. Exact text matters when wording is the contract. |

For example, changing a failed count request to `0` makes missing data look like a quiet day. A useful correction preserves the unavailable state and tests it beside a real zero. A second permission check at execution time can protect against a revoked role. Do not remove it just because the UI already checked the role.

When reporting an issue, give its location, a concrete caller or failure case, the smallest correction and a verification step. Never introduce irregular naming, formatting noise or deliberate mistakes to change how authorship is perceived.
