---
name: review
description: Review awesome_bot changes against the task, plans, specifications, tests, SOLID, OOP, TypeScript design patterns, and React composition and performance principles. Use for code review and follow-up reviews. Keep the review read-only.
---

# Review implementation

## Read first

All paths are repository-root-relative. Read `AGENTS.md`, the related task and both plans, `docs/project.md`, `docs/roadmap.md`, `docs/decisions.md`, and affected specifications. Inspect the current branch diff, relevant unchanged code, tests, and build/lint/test configuration. Establish the comparison base and distinguish pre-existing changes from the feature.

## Procedure

1. Identify the implemented feature and its documents. Documents normally remain active until `sync-specs` completes; for a retrospective review, also check the corresponding `completed/` directories. Follow the document lifecycle in `docs/project.md` (section «Хранение активных и выполненных задач»). Ask for missing references if scope cannot be established; do not guess.
2. Check every task acceptance criterion against code and evidence. Compare with approved plans; flag unexplained scope changes.
3. Check no platform libraries/types in core/tools, chat isolation in all history queries and tool calls, journaling before response decisions and logging of replies, UTC storage and chat timezone handling. Read the specifications for exact contracts.
   For affected [service boundaries](../../../docs/architecture.md) or [owner DM routes](../../../docs/architecture.md#личка-владельца-в-vk), apply the relevant [architecture audit](../../../docs/audit/prompts/container-isolation-audit-prompt.md) cases. Verify actual data paths, privileges, denial, failure and recovery on isolated fixtures. Check for host access, shared data, duplicate VK reception or jobs, and disclosure before consent. Report regressions, outstanding target work and missing evidence separately. Never infer deployment from a plan or a passing local test.
4. Perform the [code design review](#code-design-review) for changed TypeScript and React code, including tests. Recheck this step when reviewing fixes.
5. Check tests for new behavior and meaningful failures. Run appropriate available build, lint, and focused tests, mocking VK and LLM calls. Report commands and outcomes. If checks cannot run, state the limitation without claiming success.
6. Look for unrelated changes and code/specification divergence. Report pre-existing differences separately without attributing them to the feature.
7. For each finding give severity (`блокирующее`, `важное`, `мелкое`), precise file/line or document location, and explanation with the violated requirement or consequence. If there are no findings, explicitly say so. Distinguish this from unexecuted checks.

## Code design review

Read the applicable original guides linked by [write-project-code](../write-project-code/SKILL.md) as review criteria. Stay read-only. Apply the approved contracts and the actual runtime and framework versions. Trace changed behavior through its callers, implementations, and tests.

- **[SOLID](../write-project-code/references/solid/references/solid-principles.md)** — check independent reasons to change (SRP), how existing variations can be extended (OCP), substitutability including failure and cancellation behavior (LSP), the capabilities each caller consumes (ISP), and the direction of dependencies between policy and infrastructure (DIP).
- **[Object design](../write-project-code/references/solid/references/object-design.md) and [design patterns](../write-project-code/references/solid/references/design-patterns.md)** — check who owns state and invariants, how collaborators interact, and whether a pattern isolates a real variation. Look for invalid state transitions, leaky abstractions, and unnecessary delegation.
- **[Simple design](../write-project-code/references/solid/GUIDE.md)** — compare the implementation with the simplest design that meets the requirements (KISS). Identify speculative extension points with no current use (YAGNI). For repeated logic, trace which copies must change together to keep a business rule consistent (DRY). Similar syntax alone is insufficient evidence for sharing an abstraction.
- **[TypeScript](../write-project-code/references/typescript-patterns/GUIDE.md)** — inspect public contracts, unsafe assertions, narrowing of external input, exhaustive handling of variants, and error propagation. Check that tests exercise the same contracts as real callers.
- **[React composition](../write-project-code/references/composition-patterns/GUIDE.md)** — for components and hooks, including hooks in `.ts`, check ownership of state, explicit prop variants, provider boundaries, stable component identity, and composition. Trace a state change and a rerender.
- **[React behavior and performance](../write-project-code/references/react-best-practices/GUIDE.md)** — check hook dependencies, cleanup and stale async results, derived state, avoidable request waterfalls, and unnecessary renders. Use a concrete execution path or measurement for performance findings.

For a design finding, cite the applicable principle or rule, the affected caller or realistic change, the observable failure or maintenance cost, and the smallest correction with a way to verify it. Set severity by impact. Missing classes, named patterns, interfaces, or memoization alone are never defects. Keep preferences and speculative redesigns out of the findings.

## Output

Summarize the review in Russian in the response. Include scope and documents, findings with severity, location and explanation, acceptance and verification results, limitations, and an explicit passing or unresolved status for subsequent synchronization.

Include a short «Проектирование кода» section in the report. Name the affected modules and record the checks and outcome for SOLID/OOP, patterns and simplicity, TypeScript, and React. Distinguish «замечаний нет», «есть замечания», «не применимо» and «не проверено». Explain missing coverage. For documentation-only changes, a single applicability note is sufficient.

When the review produces a report, save it in `docs/reviews/` and link it from [the review index](../../../docs/reviews/README.md) and the response. Include the task number or range in the filename. Keep supporting archives and tables in `docs/reviews/materials/` and link them from the report. Preserve earlier findings when recording a follow-up review. Verify relative links before finishing. A brief status update alone needs no separate file.

## Prohibitions

- Do not edit code, tests, specifications, or statuses.
- Do not invent findings or claim checks passed without running them.
- Do not approve plans for the human or widen feature scope.
- Do not modify or delete the old bot or unrelated work.
