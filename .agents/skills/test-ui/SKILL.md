---
name: test-ui
description: "Exercise the running interface after code review and design-review for every UI task. Use for interactive UI testing, browser regression checks, mobile flows, keyboard navigation, roles, error recovery and «проверь работу интерфейса». Report observable behavior without editing the implementation."
---

# Test the working interface

During task completion, run after the [design assessment](../design-review/SKILL.md) on the same revision. For a standalone test request, use the requested scope directly. Keep the implementation and tests unchanged during verification.

## Set up the path

- Derive scenarios from the acceptance criteria, actual UI impact and design findings. Include a successful path even when design review found no issues. For each, name the role, initial state, action, expected visible result and any side effect that must not occur.
- Use an isolated build or test environment, synthetic data and a fresh browser context. Use the project's existing test tools or a browser driver such as Playwright. Stub external services and writes before loading the page. Do not use production accounts, send messages, change real permissions or publish a build as part of this check.
- Exercise the rendered product through its visible controls. Use accessible names and wait for the expected state. Unit tests, snapshots, source inspection and screenshots support the result but cannot replace an interaction. If a surface is unavailable, run the remaining checks and mark the missing path unverified.

## Exercise the changed behavior

Follow the normal entry point through completion and back. Verify the displayed outcome and relevant effects in the fixture. Select additional checks by impact.

| Affected surface | Actions and assertions |
| --- | --- |
| Navigation and roles | Open from the list and a supported deep link. Switch roles or revoke access in the fixture. Confirm the current scope and the absence of stale data or unauthorized actions. Check Back and restored focus. |
| Forms and consequential actions | Try invalid input, correct it, cancel and retry. Verify the named target, draft behavior and safe initial focus. Simulate a slow response, double activation or an uncertain result. Count fixture writes and check that retries do not duplicate the action. |
| Reports and live updates | Exercise empty, zero, partial, loading, populated, stale and error states as relevant. Change filters during a pending request. Verify the visible data follows the current selection and recovery preserves useful context. |
| Layout and accessibility | Exercise affected phone and desktop layouts, supported themes, long labels and zoom. Check clipping, unintended page scroll and obscured controls. Use touch and keyboard, including Tab, Shift+Tab, Enter, Escape and widget-specific keys. Check accessible names, focus visibility and return. |
| Motion and feedback | Run the same action with normal and reduced motion. Interrupt and repeat it. Check that input remains available, the target stays reachable, and the final state and feedback agree. Inspect the transition itself before making claims about smoothness. |

Use repository guidance for the affected roles, clients and devices. Distinguish a resized browser, an emulated host and an actual device. Check for new console errors, failed requests and regressions in adjacent paths.

## Check a refresh in progress

For changes to [refreshable blocks](../write-project-code/SKILL.md#refreshing-a-visible-block), exercise the transition in a rendered fixture. Use a controllable response so the pending state is observable.

1. Start with populated results. For activity reports, select a non-default metric and switch between today, week, month and year. Hold the next response. Record the initial controls, chart, summary and table by reference where applicable.
2. While pending, verify that the same persistent elements remain connected, the affected region has accessible loading feedback and its footprint does not collapse. Check focus, scroll, selection and neighboring controls. Inspect the blocks inside the panel. A surviving outer panel alone is insufficient.
3. Release the response. Verify updated values, dates and cleared busy state. Compare the original elements or use a mount trace to distinguish a rerender from replacement. Individual rows and chart points may change. Record before, pending and settled observations.
4. Exercise rapid changes with a late response, local failure and retry. Only the latest selection may win. For protected views, verify that revocation or a change of scope clears prior data immediately, including when an old response arrives later.

## Record the outcome

In «Тест UI» record the tested revision, environment, viewport, theme, fixture, steps, expected and actual results, and pass, fail or unverified status per scenario. Keep relevant commands and sanitized evidence. A screenshot demonstrates appearance. Include the observed state change or fixture effect to establish behavior. Never include credentials, signed launch URLs or private data.

Return reproducible failures to implementation. After fixes, review the changed code, reassess affected design and rerun the failed and related paths. Leave missing required evidence open for [review](../review/SKILL.md#output). Do not mark the task complete here.
