---
name: write-project-code
description: Use when writing, fixing, or refactoring TypeScript (.ts) or React (.tsx) code, designing component APIs, managing state, or improving rendering and data fetching. Includes Vercel’s React composition and performance guides, SOLID, object-oriented design, design patterns in TypeScript, and strict typing.
---

# TypeScript and React

Use the original guides below. Start with the guide for the decision at hand and open the relevant examples before changing code. Resolve each guide's file paths relative to its directory. Follow the user's scope, repository instructions, and installed library versions. Treat tooling commands, dependencies, and framework choices in examples as illustrative.

Apply [code quality and local conventions](references/code-quality.md) while writing production code and tests. For new or changed user interfaces, also use [redesign-ui](../redesign-ui/SKILL.md) during implementation. Follow the repository's review order once the change is ready.

For bot interactions, adapters, authorization or sends, apply [develop-bots](../develop-bots/SKILL.md) to the changed path and its tests. For queries, persistent state or migrations, apply [review-sqlite](../review-sqlite/SKILL.md) to the owning store and its tests. Use both when delivery depends on changed storage behavior.

For runtime code that changes container startup, readiness, service boundaries or deployment, apply [review-docker](../review-docker/SKILL.md) to the affected roles and select isolated checks. Merely running TypeScript in a container does not trigger a stack audit.

## React and TSX

- **Component design** — start with [Vercel Composition Patterns](references/composition-patterns/GUIDE.md). For components with many flags, compare [composition](references/composition-patterns/rules/architecture-avoid-boolean-props.md), [compound components](references/composition-patterns/rules/architecture-compound-components.md), and [explicit variants](references/composition-patterns/rules/patterns-explicit-variants.md).
- **State and context** — see [state ownership](references/composition-patterns/rules/state-lift-state.md), [provider boundaries](references/composition-patterns/rules/state-decouple-implementation.md), and [typed context interfaces](references/composition-patterns/rules/state-context-interface.md).
- **Rendering and data fetching** — use [Vercel React Best Practices](references/react-best-practices/GUIDE.md). Open the applicable rule, such as [derived state](references/react-best-practices/rules/rerender-derived-state-no-effect.md), [event handlers](references/react-best-practices/rules/rerender-move-effect-to-event.md), or [parallel requests](references/react-best-practices/rules/async-parallel.md).
- Check the runtime first. Apply React 19, server components, Next.js, and third-party library guidance only where those APIs exist. For typed props, hooks, and domain objects, also use the TypeScript guides below.

Full Vercel references with worked examples are available for [composition](references/composition-patterns/REFERENCE.md) and [performance](references/react-best-practices/REFERENCE.md). Load them selectively.

## TypeScript, SOLID, and OOP

- **Types and boundaries** — use [TypeScript Patterns](references/typescript-patterns/GUIDE.md), [type design](references/typescript-patterns/references/type-design.md), and [type-level testing](references/typescript-patterns/references/type-level-testing.md).
- **Responsibilities and dependencies** — use [Solid Skills](references/solid/GUIDE.md), [SOLID principles](references/solid/references/solid-principles.md), [object design](references/solid/references/object-design.md), and [architecture](references/solid/references/architecture.md).
- **Choosing a pattern** — consult [the pattern catalog](references/solid/references/design-patterns.md) for creational, structural, and behavioral examples. Identify the variation or dependency the pattern addresses. Keep the simplest design that meets the requirement.
- **Verification** — use [testing strategies](references/solid/references/testing.md) and [test-driven development](references/solid/references/tdd.md) to check observable behavior and failure paths. For a performance change, compare the same interaction before and after.

[Upstream revisions, file layout, and licenses](references/SOURCES.md)
