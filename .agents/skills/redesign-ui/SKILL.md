---
name: redesign-ui
description: "Design and refine product UI, role-based cabinet navigation and CRM analytics dashboards. Use for «спроектируй личный кабинет», «перегруппируй разделы», «переделай аналитику», «убери AI-слоп», clearer labels or purposeful UI animation. For evaluation alone use design-review."
---

# Design and refine product interfaces

Keep the user's intended scope. For a proposal, show the revised structure and exact copy. For an implementation, follow repository approval and coding rules. If implementation is pending approval, deliver the design and testable criteria. Leave product files unchanged until the applicable step is authorized.

Start with the affected role, the action they came for and the result they must recognize. Reuse available [design-review](../design-review/SKILL.md) findings or inspect that path. On a new screen, start with the actual fields, permissions and possible outcomes. Match the surrounding product and show only actions the current role can use or needs explained. On an existing screen, capture the starting state and name the obstacle and recognizable qualities worth keeping.

When designing a cabinet, reorganizing sections or building an analytics view, use the [cabinet structure and analytics guide](../design-review/references/cabinet-structure.md) before choosing layout and styling. Show the proposed entry point, section names, information visible at first glance and routes to details and permitted actions for the affected roles.

## Remove the template

Cover the logo and swap in an unrelated product name. Identify what still fits unchanged. Keep familiar controls that help people act. Replace interchangeable content and composition with the actual objects, decisions and states of this product. Do not infer who authored the original, remove truthful AI disclosures or invent human endorsements.

Use the [product UI guide](references/product-ui.md) for hierarchy and layout. Work from the problem that the evidence supports.

| Signal | Change to try | Test the result |
| --- | --- | --- |
| A large greeting, slogan or summary repeats the page title | Lead with the selected object, current state and next decision. Remove the duplicate line. | Can the user start the task in the first viewport? |
| Equal cards make unrelated actions, counts and warnings compete | Align comparable values in rows or a table. Keep contextual actions with the object they affect. Reserve emphasis for exceptions. | Can the user scan for the exception, see its cause and act on the right object? |
| Pills, sparkles, gradients, icon tiles and nested panels repeat without meaning | Use spacing and type to group information. Keep color or an icon where it carries a consistent meaning with a text cue. | Is the hierarchy still clear in grayscale and in both themes? |
| A polished form leaves the outcome unclear | Put scope, constraints and consequences next to the control. Give pending, success, failure and uncertain results distinct feedback. | Can the user tell whether to wait, retry, correct a field or leave? |

Keep the design system, brand and established interaction patterns unless the brief calls for replacing them. Do not substitute another stock aesthetic. On small screens, prioritize what must be seen together and preserve access to the rest.

## Write the actual interface

Use the [copy guide](references/copy.md) for labels, confirmations and recovery. Write in the product's language. Read adjacent labels aloud as a sequence. Cut promotional promises, assistant chatter, bureaucratic filler and redundant instructions. Name the action and its object. Keep role, units, timing, uncertainty and consequences whenever they change a decision.

Adapt these examples to the actual behavior of a Russian interface.

- «Откройте новые возможности управления» → remove it if the controls already explain the screen.
- «Осуществить сохранение изменений» → «Сохранить». In a dialog, tie the verb to the specific action. For example, «Подтвердить» → «Снять бан» only for lifting a ban. Check other callers before editing a shared dialog.
- «Что-то пошло не так» → «Не удалось загрузить список» with «Повторить» if retry is available. If a write might already have succeeded, offer a status check when supported.

## Loading within a screen

For [refreshable blocks](../write-project-code/SKILL.md#refreshing-a-visible-block), design the first load, a change of selection, background refresh and local failure separately. Keep the selector usable and reserve the chart or table area. Put loading feedback where values change. Preserve neighboring content and tap targets. Give assistive technology a concise status for the region and respect reduced motion.

## Make changes legible

Use the [motion guide](references/motion.md) when movement would explain a change. Identify the trigger, what moves, the end state and the reduced-motion equivalent. For example, reveal the details of the selected row without moving the next tap target. Keep feedback immediate, interruptible and understandable when motion is disabled. Avoid replaying entrances on refresh or delaying controls for an effect.

## Compare

Show before and after for the same scenario, or the key states of a new screen. Describe what moved, what was removed, the exact revised text and why the task should be easier. Label proposals and mockups clearly. Keep measured differences separate from predictions. Pass the affected states and checks into the repository's final sequence of [code review](../review/SKILL.md#interface-checks), [design review](../design-review/SKILL.md) and [UI testing](../test-ui/SKILL.md).

[Guide sources and license](references/SOURCES.md)
