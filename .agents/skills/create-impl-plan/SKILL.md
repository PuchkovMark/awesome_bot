---
name: create-impl-plan
description: Turn a human-approved awesome_bot feature plan into ordered implementation steps and tests. Do not use before feature-plan approval or to start coding.
---

# Create an implementation plan

## Read first

All paths are repository-root-relative. Read `AGENTS.md`, the input feature plan in `docs/plans/`, its task, related specifications, `docs/decisions.md`, `docs/roadmap.md`, and `docs/templates/impl-plan.md`. Inspect affected code and build/test configuration to make paths and checks concrete. Report missing code or configuration rather than inventing existing files.

## Procedure

1. Verify the feature plan is human-approved and has status `утверждено`. Otherwise refuse implementation planning and explain the missing approval; never approve it yourself.
2. Check that its task is approved and that open questions do not block implementation. Surface blockers to the user.
   For bot behavior, apply [develop-bots](../develop-bots/SKILL.md) to map affected flows to adapter fixtures, role checks, delivery and replay tests. For storage, apply [review-sqlite](../review-sqlite/SKILL.md) to select query, isolation or migration fixtures and recovery checks. Put applicable evidence in the steps that introduce the behavior. Plan a joint restart case when both paths change.
   For container work, use [review-docker](../review-docker/SKILL.md) to select offline checks, isolated rehearsals and post-change evidence. Identify lab prerequisites, data preservation, affected peers and the last safe rollback point. Keep live observation separate from fault injection.
3. Create `docs/impl-plans/NNN-short-name.md` in the active directory, preserving the task number and slug. Check both active and `completed/` directories for collisions; never overwrite completed work. Follow the document lifecycle in `docs/project.md` (section «Хранение активных и выполненных задач»). Use the Russian template and common header: number, title, status `черновик`, date, related document links.
4. Write ordered steps, each with a goal, affected modules/files, tests to write and run, and completion conditions including a successful build, passing tests, and expected behavior. Identify proposed new files as new.
5. Every step must leave the project working; do not postpone all integration and validation until the end. Respect roadmap order and mock network calls in tests.
   For affected [service boundaries](../../../docs/architecture.md) and [VK routes](../../../docs/architecture.md#личка-владельца-в-vk), map relevant [architecture audit](../../../docs/audit/prompts/container-isolation-audit-prompt.md) checks to specific steps. Plan positive and denied cases, outage and reconnection on isolated fixtures. For transitions, verify rollback, one receiver, one backup schedule and no repeated actions or permissions restored by stale data. Mark any future test helpers as new.
6. Add a separate final step starting with [code review](../review/SKILL.md), including boilerplate, fit with local conventions and test quality. For changes affecting the interface, plan [redesign-ui](../redesign-ui/SKILL.md) during UI implementation. In the final step, follow code review with [design-review](../design-review/SKILL.md), then [test-ui](../test-ui/SKILL.md). Specify affected roles, screens, states, test environment, user actions, expected visible results and evidence. Include indirect UI changes from data and permissions. Keep per-step development tests in place.
   Plan resolution and re-review of findings in the same order. Run [sync-specs](../sync-specs/SKILL.md) only after all applicable checks pass. Include moving the completed task and both plans to their corresponding `completed/` directories, recording completion dates, and updating and checking internal and incoming links. Name affected documents, final paths, and final acceptance checks.
7. Verify coverage of the task and feature plan. Present the draft and request human approval before implementation, as required by the project workflow.

## Output

One Russian draft implementation plan, its link, blockers if any, and a request for human approval.

## Prohibitions

- Do not proceed from an unapproved feature plan.
- Do not implement, install dependencies, or change code or specifications.
- Do not expand the approved scope or overwrite existing plans.
- Do not self-approve or set `утверждено`.
- Do not modify or delete the old bot or unrelated work.
