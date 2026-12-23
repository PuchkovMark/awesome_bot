# Isolated Docker rehearsals and updates

Use for implementation planning and authorized lab checks. A plan describes these experiments without running them. Follow the [lab prerequisites](../../../../ops/stack/README.md) and the [project audit](../../../../docs/audit/prompts/container-isolation-audit-prompt.md). No procedure here targets a working installation.

## Before a run

- Verify a dedicated test host and daemon, separate project name, network prefix, ports, volumes, paths, settings, sockets and synthetic accounts. Check [lab setup and cleanup](../../../../ops/stack/tests/lab.sh) and the selected script before execution. The image tags used by the lab are shared within a daemon. A new project name alone cannot isolate those tags, host policy or bind paths.
- Use replacements for VK, model calls, external services and publication. Keep production credentials, databases, backups, messages, workspaces, Docker sockets and real owner sessions out of the lab. Do not bypass admission guards. If a prerequisite is missing, keep the affected case open and continue independent checks.
- Record the tested revision and local changes, build target, platform, versions, source and target schema, initial service identity, data and expected counter values. During image work compare [build context](https://docs.docker.com/build/concepts/context/), [build stages](https://github.com/docker/skills/blob/main/skills/docker-build-strategies/SKILL.md), final dependencies and resulting image size. Avoid placing secrets in image layers, arguments or cached outputs.

## Select scenarios by change

Run from the project root on the isolated stand unless the linked guide specifies a separate directory. Build the lab images with `bash ops/stack/tests/images.sh` when needed. Use only relevant experiments. Record the command, observable result and untested conditions. Never treat an unavailable test as passed.

| Change | Existing checks and evidence to collect |
| --- | --- |
| [Compose](https://github.com/docker/skills/blob/main/skills/docker-compose-patterns/SKILL.md), initialization or image | `bash ops/stack/tests/acceptance.sh clean` and `bash ops/stack/tests/initialization.sh`. Verify four roles, cold start, repeated start, expected defaults and refusal on missing mandatory settings. Compare persisted markers and ownership. |
| Privileges and mounts | `bash ops/stack/tests/isolation.sh files`. Verify allowed data and socket paths and denial across roles, including host administration, Docker control and private credentials. Check both owner and ordinary-user paths. |
| Service interruption and commands | `bash ops/stack/tests/channels.sh` and `bash ops/stack/tests/cabinet-controls.sh`. Compare each affected dependency to the [outage matrix](../../../../docs/architecture.md#что-остаётся-доступным-при-сбое). Check independent services, pending work, one intended recipient and no repeated mutation after recovery. |
| Lost or replaced data, backups | `bash ops/stack/tests/loss.sh` for missing data and `bash ops/stack/tests/backup-live.sh` for synthetic backup behavior. Verify the actual [backup scope](../../../../docs/architecture.md#резервное-копирование). Test missing or mismatched data without modifying the original fixture. |
| Network or admission | Follow the [dedicated network lab](../../../../ops/stack/network/README.md#сетевой-опыт-с-четырьмя-образами). Use its manifest, independent simulators and controlled IPv4 and IPv6 paths. Check allowed and denied traffic before and after recreation or restart. A marker, a file isolation test or a Compose bridge name cannot establish the host policy. |
| Legacy transition | `bash ops/stack/tests/transition.sh` on independent copies. Exercise interruption, resumption and safe return before the first new application start. Reconcile both sets after a start. |

For a broader run inspect [the acceptance entry point](../../../../ops/stack/tests/acceptance.sh). The network stage can return exit code 3 when the required test manifest is missing. Report that limitation separately. Verify coverage against the audit, including a cold start with a missing peer, a stalled connection, a lost acknowledgement and reconnection if relevant. Add missing scenarios to the implementation plan instead of assuming the existing commands exercise them all.

## Preserve state and decide when to stop

For an update identify the previous and candidate image IDs, data owners, compatible schema versions, validated backups and what each excludes. Separate a restart of one process, restart of a container, recreation with preserved volumes and an upgrade that changes persisted data. Compare connection generations, sessions, permissions, receipts, queue state and backup schedule as applicable. A successful build does not prove a safe rollback.

For the [legacy cutover](../../../../docs/guide/migration.md#переключение-тестового-сообщества-и-возврат), verify one VK receiver and one backup scheduler. Automatic rollback after preparation or activation requires [all target containers to remain in the created state](../../../../ops/stack/transition.py). Once any new application has started, preserve both sets and reconcile changes, including receipts and sessions, even if no new VK traffic was observed. For other upgrades determine reversibility from their actual compatibility contract.

The [legacy rehearsal](../../../../ops/stack/tests/legacy.sh) exercises return before the first start. Separately verify on disposable volumes that return is refused after starting a new service with no incoming VK events. The [gateway transfer test](../../../../ops/gateway/tests/migration.sh) has a distinct first-event condition for its own transfer. It cannot establish rollback safety for all volumes.

If identity, backup validity or delivery outcome is uncertain, stop the affected mutation, retain the evidence and report the unresolved precondition. Reconcile before retrying. Remove only disposable resources created by this run through scoped lab cleanup. Never use broad pruning or volume deletion as recovery.
