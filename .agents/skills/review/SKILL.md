---
name: review
description: "Review awesome_bot code and tests against the task, plans, specifications, local style and design principles. Check for boilerplate and AI-like code smells. Start here after implementation. For UI changes follow with design-review and test-ui. Keep reviews read-only."
---

# Review implementation

## Read first

All paths are repository-root-relative. Read `AGENTS.md`, the related task and both plans, `docs/project.md`, `docs/roadmap.md`, `docs/decisions.md`, and affected specifications. Inspect the current branch diff, relevant unchanged code, tests, and build/lint/test configuration. Establish the comparison base and distinguish pre-existing changes from the feature.

## Procedure

1. Identify the implemented feature and its documents. Documents normally remain active until `sync-specs` completes; for a retrospective review, also check the corresponding `completed/` directories. Follow the document lifecycle in `docs/project.md` (section «Хранение активных и выполненных задач»). Ask for missing references if scope cannot be established; do not guess.
2. Check every task acceptance criterion against code and evidence. Compare with approved plans; flag unexplained scope changes.
   During code review, use [develop-bots](../develop-bots/SKILL.md) for affected bot flows, platform adapters, authorization and delivery. Use [review-sqlite](../review-sqlite/SKILL.md) for database access, persistent state, migration and recovery changes. If both apply, trace one event through commit, restart and redelivery. Recheck affected cases after fixes.
   For Dockerfiles, Compose, service isolation, health, resource use or upgrades, apply [review-docker](../review-docker/SKILL.md) during code review. Distinguish configuration, lab and installation evidence. Keep working installations read-only.
3. Check no platform libraries/types in core/tools, chat isolation in all history queries and tool calls, journaling before response decisions and logging of replies, UTC storage and chat timezone handling. Read the specifications for exact contracts.
   For affected [service boundaries](../../../docs/architecture.md) or [owner DM routes](../../../docs/architecture.md#личка-владельца-в-vk), apply the relevant [architecture audit](../../../docs/audit/prompts/container-isolation-audit-prompt.md) cases. Verify actual data paths, privileges, denial, failure and recovery on isolated fixtures. Check for host access, shared data, duplicate VK reception or jobs, and disclosure before consent. Report regressions, outstanding target work and missing evidence separately. Never infer deployment from a plan or a passing local test.
4. Apply the [code quality checklist](../write-project-code/references/code-quality.md) to all changed code and tests. For TypeScript and React also perform the [code design review](#code-design-review). Recheck both on fixes.
5. Check tests for new behavior and meaningful failures. Run appropriate available build, lint, and focused tests, mocking VK and LLM calls. Report commands and outcomes. If checks cannot run, state the limitation without claiming success.
6. Look for unrelated changes and code/specification divergence. Report pre-existing differences separately without attributing them to the feature.
7. For each finding give severity (`блокирующее`, `важное`, `мелкое`), precise file/line or document location, and explanation with the violated requirement or consequence. If there are no findings, explicitly say so. Distinguish this from unexecuted checks.
8. Record the code verdict first. For task completion, follow the [interface checks](#interface-checks) automatically when applicable. Honor a narrower user request such as code review only.

## Code design review

Read the applicable original guides linked by [write-project-code](../write-project-code/SKILL.md) as review criteria. Stay read-only. Apply the approved contracts and the actual runtime and framework versions. Trace changed behavior through its callers, implementations, and tests.

- **[SOLID](../write-project-code/references/solid/references/solid-principles.md)** — check independent reasons to change (SRP), how existing variations can be extended (OCP), substitutability including failure and cancellation behavior (LSP), the capabilities each caller consumes (ISP), and the direction of dependencies between policy and infrastructure (DIP).
- **[Object design](../write-project-code/references/solid/references/object-design.md) and [design patterns](../write-project-code/references/solid/references/design-patterns.md)** — check who owns state and invariants, how collaborators interact, and whether a pattern isolates a real variation. Look for invalid state transitions, leaky abstractions, and unnecessary delegation.
- **[Simple design](../write-project-code/references/solid/GUIDE.md)** — compare the implementation with the simplest design that meets the requirements (KISS). Identify speculative extension points with no current use (YAGNI). For repeated logic, trace which copies must change together to keep a business rule consistent (DRY). Similar syntax alone is insufficient evidence for sharing an abstraction.
- **[TypeScript](../write-project-code/references/typescript-patterns/GUIDE.md)** — inspect public contracts, unsafe assertions, narrowing of external input, exhaustive handling of variants, and error propagation. Check that tests exercise the same contracts as real callers.
- **[React composition](../write-project-code/references/composition-patterns/GUIDE.md)** — for components and hooks, including hooks in `.ts`, check ownership of state, explicit prop variants, provider boundaries, stable component identity, and composition. Trace a state change and a rerender.
- **[React behavior and performance](../write-project-code/references/react-best-practices/GUIDE.md)** — check hook dependencies, cleanup and stale async results, derived state, avoidable request waterfalls, and unnecessary renders. Use a concrete execution path or measurement for performance findings.
- **[Refresh continuity](../write-project-code/SKILL.md#refreshing-a-visible-block)** — trace a populated view through a pending request and completion. Inspect ancestor branches, keys and fallback boundaries. Check for tests that catch accidental remounts, misleading old values and stale replies. Distinguish ordinary renders and necessary access resets from unexpected loss of state.

For a design finding, cite the applicable principle or rule, the affected caller or realistic change, the observable failure or maintenance cost, and the smallest correction with a way to verify it. Set severity by impact. Missing classes, named patterns, interfaces, or memoization alone are never defects. Keep preferences and speculative redesigns out of the findings.

## Interface checks

Determine impact from what the user sees or can do. Include new screens, CSS, copy, motion, focus, controls and changes to data, permissions or errors that reach an interface. Trace indirect effects through the consumer even when the diff contains no frontend files. For internal changes with no UI impact, state why both UI stages are inapplicable.

For work affecting UI, continue on the reviewed revision in this order.

1. Use [design-review](../design-review/SKILL.md) to assess the current user need, usability, visual hierarchy, accessibility, generic styling, copy and motion. Record the design assessment and the behaviors to verify.
2. Use [test-ui](../test-ui/SKILL.md) to exercise the working interface. Record actual outcomes separately. A design assessment or component test alone cannot establish that the task works in a browser.

If a defect prevents the next check, record the affected scenario as unverified. Continue independent checks. Keep fixes outside the read-only review. During implementation, correct in-scope findings, then review the changed code again and repeat affected design and interaction checks in order. Keep evidence tied to the revision it covers.

## Output

Summarize the review in Russian in the response. Include scope and documents, findings with severity, location and explanation, acceptance and verification results, limitations, and an explicit passing or unresolved status for subsequent synchronization.

Include a short «Проектирование кода» section in the report. Name the affected modules and record the checks and outcome for SOLID/OOP, patterns and simplicity, TypeScript, and React. Include «Стиль и шаблонный код» for boilerplate, redundant logic, unjustified workarounds and test quality. Ground findings in observable costs, never a guess about authorship.

Where applicable, include «Боты и доставка», «SQLite и миграции» and «Docker и контейнеры» as separate parts of the code assessment. Name the platform, database owner or affected services, scenarios, evidence, findings and unverified cases. Distinguish neutral tests from a working adapter and disposable fixtures from production.

For UI work, add separate «Дизайн и удобство» and «Тест UI» sections in the same report. Record scope, evidence, outcomes, gaps and any rechecks. Distinguish «замечаний нет», «есть замечания», «не применимо» and «не проверено». Explain missing coverage. A code-only verdict leaves any required UI checks open. For documentation-only changes, a single applicability note is sufficient.

When the review produces a report, save it in `docs/reviews/` and link it from [the review index](../../../docs/reviews/README.md) and the response. Include the task number or range in the filename. Keep supporting archives and tables in `docs/reviews/materials/` and link them from the report. Preserve earlier findings when recording a follow-up review. Verify relative links before finishing. A brief status update alone needs no separate file.

## Prohibitions

- Do not edit code, tests, specifications, or statuses.
- Do not invent findings or claim checks passed without running them.
- Do not approve plans for the human or widen feature scope.
- Do not modify or delete the old bot or unrelated work.
