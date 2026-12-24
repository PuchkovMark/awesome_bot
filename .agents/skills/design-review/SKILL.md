---
name: design-review
description: "Evaluate usability, accessibility, visual quality, generic styling, role-based navigation and CRM dashboards. Use after code review and before test-ui for UI tasks, or for standalone critique such as «оцени кабинет администратора», «как расположены разделы», «оцени аналитику» and «что выглядит шаблонно». Read-only."
---

# Design review

Review the interface people encounter. Keep product files, permissions and live data unchanged. A request for recommendations can include concrete alternative labels and layouts. Report in the user's language. During task completion, assess the version checked by [code review](../review/SKILL.md#interface-checks) and pass the resulting scenarios to [test-ui](../test-ui/SKILL.md). A standalone design critique can start directly from the supplied screen.

## Start from a task

Identify the role, starting point, decision and visible sign of completion. Follow the repository's product rules and access boundaries. For a broad review, cover each distinct role separately, including how someone with multiple roles knows which one is active. For a single component, include the interaction that opens it and the return path.

For reviews of cabinet structure, CRM navigation, role-specific content or analytics, use the [cabinet structure and analytics guide](references/cabinet-structure.md). Reconstruct the current paths and assess what each role can find and decide. When asked to rethink the menu, include a proposed section map and explain the trade-offs. Keep proposals in the review.

Use the running UI with isolated test data when available. Capture a baseline with the role, state, viewport and theme. Exercise only simulated writes on fixtures. Keep private content, login parameters and identifiers out of evidence. If limited to an image or source, still review what it shows. Name the interactions that remain unverified.

## Check whether the UI still serves the user

For each affected role, name the decision this screen supports today. Compare visible actions with current capabilities, permissions and data. Look for obsolete instructions, controls that lead nowhere, stale or misleading states and steps left over from an earlier workflow. Check frequent tasks at realistic volumes and the first visit without prior product knowledge. Use actual usage evidence when available. Mark inferred frequency or preferences as assumptions.

Compare navigation, controls and feedback with current platform conventions and the rest of the product. Verify a version-dependent claim against the relevant official guidance when it affects the decision. A fashionable style alone is no reason to replace a working interaction.

## Walk the path

1. **First impression.** Before reading the implementation, note what draws the eye, where the user is, what they can do next and what result they should expect. Compare with the intended task.
2. **Usability.** For a flow review, use the [task walkthrough](references/walkthrough.md). Try the path with first-time and repeat use in mind. Record the actual sequence, backtracking, repeated input, ambiguous choices and context the user has to remember. Treat predicted confusion as a hypothesis until observed with users.
3. **Feedback and recovery.** Try relevant empty, loading, populated, stale, denied and failure states. Distinguish zero from unavailable data and pending from confirmed actions. Check cancellation, retry and the cost of choosing the wrong object. Verify that a risky confirmation names the target and consequence.
   For [loading within a screen](../redesign-ui/SKILL.md#loading-within-a-screen), inspect the pending frame between two populated results. Flag a collapsed chart, disappearing controls, displaced tap targets or a mismatch between the selected period and visible values. Pass the transition to [test-ui](../test-ui/SKILL.md#check-a-refresh-in-progress).
4. **Visual quality.** Use the applicable sections of the [visual checklist](references/visual-checklist.md). Inspect the rendered hierarchy, alignment, spacing, typography, color, data density and interactive states. Use measurements for claims about contrast, clipping and hit areas. Treat checklist examples as heuristics, subject to the product and applicable accessibility criteria.
5. **Product character.** Mentally remove the logo. Which words, data, priorities and actions still explain this particular task? Flag interchangeable slogans, repeated introductions, arbitrary badges, uniform tiles or effects only when they obscure meaning, waste space or make unlike actions look equivalent. Explain what should stay. Appearance cannot establish authorship.

For responsive web work, compare a narrow phone and desktop using the same data. Inspect the design at intermediate breakpoints, with long labels, zoom and supported themes where they affect the task. Evaluate whether motion explains a change, whether feedback remains clear without motion and whether controls look actionable with touch and keyboard. A screenshot alone cannot establish keyboard behavior, motion quality or task success.

## Return a decision

Lead with the most consequential obstacle and one useful feature to preserve. Report the current usefulness of the flow, ease of use, accessibility and visual quality. Explicitly address generic visual patterns and copy, even when none caused problems. For each reviewed path say whether it was completed, completed with friction, blocked or untested. Avoid an unsupported overall score.

For each finding give the priority, role and exact location, observed evidence, effect on the task, smallest useful change and a repeatable check. Link a screenshot or source location when available. Use **blocking** for an impossible task or serious risk, **important** for a likely error or substantial detour, and **minor** for local friction. Keep optional aesthetic preferences separate. If the evidence shows no problem, say which tasks passed and what remains untested.

On task completion, record «Дизайн и удобство» and state which user actions and outcomes the UI test must verify, including the normal path when there are no findings. For a follow-up, repeat the same path with the same data and viewport. Mark each finding resolved, remaining or unverified and call out regressions. Use [redesign-ui](../redesign-ui/SKILL.md) for authorized changes outside the review.

[Checklist source and license](references/SOURCES.md)
