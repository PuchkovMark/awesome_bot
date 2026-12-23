# Task walkthrough

Write a goal in the user's words, without giving away the route. For example, “Find out which conversation needs attention and why” tests discovery. “Open the second card” tests a known target. State which question the review answers.

## Collect comparable evidence

| Decision | Probe | Useful evidence |
| --- | --- | --- |
| Where do I start? | From the normal entry point, identify the current role, scope and likely first action. Try the same task from a deep link if supported. | First visible cues, plausible competing controls, a need to scroll or open another section to find the action. |
| Which item needs attention? | Try long names, similar items and an exception among normal entries. Compare what fits on a phone with the desktop view. | Can the user compare name, state, cause and applicable action together? What disappears at a breakpoint? |
| What will change? | Pick an item, open a consequential action, inspect its wording, then cancel. | Exact target, scope, duration and consequence shown at decision time. Initial focus, escape path, restored selection and any unexpected changes. |
| Did it work? | On isolated fixtures, vary latency and outcome. Check the visible state and accessible announcement while pending, after success and on an ambiguous result. | Is a second submission possible? Does the UI distinguish acceptance from completion and explain safe recovery? |
| Can I resume? | Navigate back, retry a failed read, switch context, then return. | Preserved filters, focus, scroll and drafts within the same context. No stale data from another context after switching roles. |

For a narrow request, take just the relevant rows. Observe the interface before inspecting source to explain a suspected cause. Check alternatives with the same role, data, starting state and input method. Count actions or measure layout only when the difference affects the task. A confirmation can be worth an extra step.

## Interpret the result

- **Completed** means the success condition was visible and the route worked with the tested input.
- **Friction** means the goal was reached with an observable obstacle. Record the extra lookup, repeated entry or missed feedback.
- **Blocked** means the intended user could not safely finish. An intentional access denial can be correct behavior.
- **Untested** means a prerequisite or observation was missing. A screenshot can show an obscured button but cannot prove a failed activation.

Separate observation, interpretation and proposal. For example, a header wrapping to two rows is observable. Lost space for a frequent action can be measured. Whether a shorter label is clearer needs a comprehension check. Never report automated click times as user speed or an expert walkthrough as a user study.
