---
name: develop-bots
description: Design, implement or review VK community bots and Telegram bots in awesome_bot. Use for chat flows, commands, callbacks, platform adapters, authorization, message routing, delivery and recovery. A cabinet-only layout change or a Mini Apps launch alone does not need this skill.
---

# Bot behavior in awesome_bot

Use this within the requested stage of the [project workflow](../../../AGENTS.md#цикл-фичи-и-скиллы). For a proposal, produce decisions or acceptance scenarios. For an audit, stay read-only. During authorized implementation follow [write-project-code](../write-project-code/SKILL.md). Opening this guide does not authorize registering a bot, changing a webhook, publishing a message or touching a live installation.

## Pick the boundary

Read [end-to-end processing](../../../docs/specs/architecture.md#сквозная-обработка), the relevant [channel contract](../../../docs/specs/channels.md) and the feature specification. Compare [real adapters](../../../src/channels/index.ts), [events](../../../src/contracts/events.ts), [capabilities](../../../src/contracts/capabilities.ts) and the [roadmap](../../../docs/roadmap.md). State which behavior exists and which would need a new contract.

- For VK community events, private routing or sends, use [the VK guide](references/vk.md).
- For a Telegram bot, delivery endpoint or topic, use [the Telegram guide](references/telegram.md). A roadmap item or a fake adapter is not evidence of a working integration.
- For shared behavior, check the neutral path once and use the relevant guide for each affected platform. Apply [review-sqlite](../review-sqlite/SKILL.md) when changing persistent state, receipts, queries or recovery semantics.

If a change affects the receiver's container, inter-service sockets, deployment or restart behavior across services, use [review-docker](../review-docker/SKILL.md) for those boundaries. Keep a conversation-only review on the bot path.

## Build a new flow

For a new bot or channel, specify its first useful exchange before choosing an SDK. Write a short DM and a group example with the actual command, reply, next action and failure text. Use [existing commands and limits](../../../docs/specs/commands-and-limits.md) and [group etiquette](../../../docs/specs/chat-etiquette.md). State when the bot must stay quiet and how a person can exit a pending flow. Keep private results out of shared replies.

Map the exchange to a single receiver, a normalized event, a routing decision, a permitted handler or tool, and an observable send result. Reuse existing handlers where the operation is the same. For multi-step flows identify which user, group or topic owns the pending choice, its expiry and what happens to a second reply after completion. Begin authorized work with an end-to-end fixture, including duplicate input and a denied actor. Add platform-specific behavior behind tested capabilities.

## Follow one conversation through the system

1. Start with an actual user request in the product's language. Identify who spoke, in which chat or topic, what they addressed, what response or silence they should observe and who can see it. Include ambiguous input, cancellation and the way back after failure when they matter. Separate a question about an action from authorization to perform it.
2. Trace the trusted origin into the neutral event. Keep SDK types, raw payloads, credentials and platform parsing in the adapter. Check [scoped identities and UTC](../../../docs/specs/architecture.md#идентификаторы-время-и-изоляция), connection generation, sender, reply author, mentions and attachments. Equal numeric IDs on different platforms do not establish shared identity. Ignore unsupported events without creating a job.
3. For admitted messages with the bot enabled, verify journal insertion before the reply decision, even when the bot stays silent. With the bot disabled, verify the paused journal and only documented recovery actions. Check private, normal, active and silent rules where affected. Keep the router pure. A bot's own output must not start a reply loop.
4. Trace [tool selection and enforcement](../../../docs/specs/tools.md#отбор-и-проверка-вызова) for each model step. An adapter capability says what is possible. The harness and action still check actor, scope, role, target and current authorization. Reject unavailable or unissued calls. Text, forwarded content, callbacks and model output cannot grant authority. Recheck on confirmation and after delays.
5. Follow the visible result through queueing, delivery and recovery. Identify the durable key and the point of acceptance. Exercise a replay, restart and lost acknowledgement. Count actual side effects and journal entries. On uncertain delivery, reconcile the original attempt or report uncertainty according to the contract. Never guess success or blindly repeat a mutation.
6. If the change affects prompts, personas or a model, include the relevant [evaluations](../../../docs/specs/evals.md). For service or permission changes, select the relevant [isolated architecture checks](../../../docs/audit/prompts/container-isolation-audit-prompt.md). Check cabinet effects only where the person sees a change.

## Evidence for the current stage

In a task, describe observable success, refusal and recovery. In a plan, name the adapter, data owner, authorization and failure behavior. In an implementation plan, map those cases to real modules and tests. For code or review, use mocked transports and compare the intended reply, actual recipient, authorized action count, journal and recovery. Never send a real message to prove a test. Distinguish simulated, client and deployment evidence.

Select relevant tests from `npm test -- --maxWorkers=1 platform-imports application-journal-decisions tool-registry tool-authorization chat-queue-recovery` and the platform guide. In a static assessment, list missing checks without running them or editing an approved plan. For review, report findings in Russian with severity, path, triggering event, user impact and a reproducible check. Mark missing evidence explicitly. Keep the existing review order.
