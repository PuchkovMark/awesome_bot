# VK community bots

Use [VK Gateway](../../../../docs/specs/channels.md#протокол-vk-gateway), [owner DM routing](../../../../docs/architecture.md#личка-владельца-в-vk) and the actual [deployment stage](../../../../docs/roadmap.md#развёртывание-трёх-приложений). For new VK methods, check the current VK documentation and the installed `vk-io` version. The [VK development kit](https://github.com/VKCOM/vk-dev-agent-kit) can help locate the documentation. Mini Apps launch verification does not establish a user's bot role.

## Trace the relevant path

- **Intake.** Trace a synthetic page through [Long Poll](../../../../src/channels/vk/long-poll.ts), the [gateway service](../../../../src/gateway/service.ts), [inbound routing](../../../../src/gateway/inbound.ts), [receipts](../../../../src/gateway/receipts.ts) and the [client](../../../../src/channels/vk/gateway-client.ts). Identify who owns the community token, checkpoint and acknowledgement. Preserve one receiver and one route per event. A bot feature must not start another poller.
- **Addressing.** Check [normalization](../../../../src/channels/vk/normalize.ts) for a DM, group mention with punctuation, reply to the bot, reply to someone else, an unverified author, group membership actions and repeated messages. Distinguish the peer, sender, message ID and conversation-local ID. Use the ID required by each method. Verify unsupported or stale attachments do not leak raw VK data.
- **Authority.** Compare the same request by an authorized local administrator, a VK administrator without a bot role, an ordinary member and an owner. Confirm role revocation and reconnection invalidate stale actions. For [gateway actions](../../../../docs/specs/channels.md#действия-через-vk-gateway), check negotiated support and actual permissions before offering a tool.
- **Private routes.** Mix owner DM, ordinary DM and a group message from the owner on one page. Check the bound recipient, any required owner consent and exactly which message or files pass through. Group text cannot open a personal session. An interruption after handoff must not silently switch assistants or repeat an action.
- **Delivery.** Check the original request and send identity, destination and receipt before retry. Exercise rate limiting, a partial send, a disconnect before acceptance and a lost acknowledgement after acceptance. Keep unknown outcomes distinct from definite failure. Verify [downtime behavior](../../../../docs/architecture.md#если-пенёк-недоступен) and no replay of skipped requests on recovery.

## Separate three different acknowledgements

For a command, trace gateway handoff, the bot's durable execution result and the outgoing platform receipt separately. Check [the bot's inbound handler](../../../../src/channels/vk/inbound.ts) for the scope of command receipts. The private-message checkpoint does not prove a group command executed. Follow the group action's own recorded outcome and actual destination.

On disposable, separate service stores, interrupt after handoff and again after a simulated successful send but before acknowledgement. Reopen, replay the same page and compare the number of invocations, committed changes, messages delivered and checkpoint movement. Also issue a genuinely new command with identical text and a new ID. Use [the gateway audit](../../../../docs/audit/prompts/container-isolation-audit-prompt.md#4-единственный-получатель-vk-общая-личка-и-codex) for boundary tests.

For timing-sensitive fixtures, match the wait condition to the exact page or request being tested. Seeing a message in a fake bot callback can precede the gateway checkpoint for that page. Keep any first-run discrepancy visible when reporting retries.

Choose the smallest relevant test group and extend with the feature's own tests.

| Concern | Existing command |
| --- | --- |
| Intake and normalization | `npm test -- --maxWorkers=1 vk-long-poll vk-inbound-normalization vk-inbound-integration gateway-inbound` |
| Delivery and outages | `npm test -- --maxWorkers=1 gateway-receipts gateway-delivery gateway-downtime vk-api-rate-limit` |
| Group action and private delivery from a group | `npm test -- --maxWorkers=1 gateway-actions tests/application-personal-data.test.ts` |
| Permissions and private routing | `npm test -- --maxWorkers=1 gateway-actions gateway-owner-routing vk-owner-consent gateway-attachment-privacy` |
