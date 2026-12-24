---
name: review-docker
description: Review Dockerfiles, Compose, isolation, health, resources, volumes, deployment and rollback in awesome_bot. Use for Docker incidents, read-only installation audits and service updates. Also covers «обнови кабинет ВК», VK Mini Apps releases, VK Hosting URLs and sign-in diagnostics. Skip ordinary features that merely run in a container.
---

# Docker review for awesome_bot

Use this within the requested [workflow stage](../../../AGENTS.md#цикл-фичи-и-скиллы). Start with the user's question, affected service and available evidence. For a standalone review, return findings without changing files, containers or deployment. A request to create a skill, plan a release or read code never grants access to a running installation.

## VK cabinet

For a cabinet update, hosting link or Mini Apps sign-in issue, follow [VK cabinet releases and checks](references/vk-cabinet.md). Distinguish the Docker site and API from the client on VK Hosting. Apply only the requested part. A request for links or diagnostics leaves both deployments unchanged.

## Select the environment

- **Repository or design.** Compare [Compose](../../../compose.yaml), affected [service builds](../../../services/), [startup code](../../../ops/stack/runtime/), [architecture](../../../docs/architecture.md#границы-доступа) and [deployment stage](../../../docs/roadmap.md#развёртывание-трёх-приложений). The optional offline check below uses no installation settings.
- **Running installation.** For an authorized inspection, use [read-only diagnostics](references/diagnostics.md). Confirm the target and scope before querying metadata. If unavailable, continue with the artifacts at hand and state which claims remain unverified.
- **Isolated rehearsal.** For authorized builds, failure injection, network checks, upgrades or recovery, use [the lab guide](references/rehearsal.md). Follow the relevant parts of the [architecture audit](../../../docs/audit/prompts/container-isolation-audit-prompt.md). Never run a lab procedure on the working installation. Keep actual deployment separate from review.

## Trace the affected boundary

Check the current files against this baseline. For each affected path name the caller, receiver, identity, allowed operation, required denial and result if a peer disappears.

| Service | Boundary to verify |
| --- | --- |
| `gateway` | Single VK receiver, community sends, checkpoint and receipts. Private gateway state. Distinguish VK connectivity, bot registration and [owner DM routing](../../../docs/architecture.md#личка-владельца-в-vk). |
| `penek` | Own SQLite, documents and one [internal backup schedule](../../../docs/architecture.md#резервное-копирование). Distinguish the bot process from its supervisor and the container. |
| `openclaw` | Own profile and workspace. Ordinary service operations and a temporary administrative session in Пенёк have separate channels. Neither grants host or Docker control. |
| `cabinet` | Own auth store. The site and Mini Apps share the server. Only its HTTP port is published on loopback in the base model. Access to Пенёк goes through authorized requests. |

- Check the effective non-root identity and groups, read-only root, explicit writable paths, dropped capabilities and privilege restrictions. Map every shared mount to its intended socket, direction and role. A read-only socket mount can still carry requests. Reject unintended access to Docker, host management, private data or another role's secrets.
- Compare network membership, published ports, [per-boot admission](../../../ops/stack/runtime/network-admission.mjs) and independent [host policy evidence](../../../ops/stack/network/README.md). Separate bridges alone cannot establish IPv4 or IPv6 isolation.
- For an image change inspect the matching `services/<role>/Dockerfile` and `Dockerfile.dockerignore`. Check final stage, runtime user, entrypoint, build inputs, native dependencies, secrets, cache reuse and image size. Compare the same build target, platform and cache conditions. Keep migration and backup behavior in view before changing the runtime.
- Pair with [develop-bots](../develop-bots/SKILL.md) for changed delivery or permissions and [review-sqlite](../review-sqlite/SKILL.md) for changed data paths, backups, schema compatibility or restoration. A container restart alone does not prove an application action or recovery succeeded.

## Offline Compose check

From a trusted project root, after checking the file for external includes and build inputs, use this Bash example for the base model only. It isolates Docker configuration and the daemon endpoint. Do not drop the isolation if the local Compose plugin is missing.

```bash
(
  set -eu
  docker_review_scratch=$(mktemp -d)
  trap 'rmdir "$docker_review_scratch"' EXIT
  offline_compose() {
    env -i PATH="$PATH" HOME="$docker_review_scratch" DOCKER_CONFIG="$docker_review_scratch" \
      DOCKER_HOST="unix://$docker_review_scratch/no-daemon.sock" \
      docker compose --project-name penek-review --env-file /dev/null --file compose.yaml config "$@"
  }
  offline_compose --quiet
  offline_compose --services
)
```

Expect the four service names in any order. This [configuration check](https://docs.docker.com/reference/cli/docker/compose/config/) does not inspect running containers or prove that secrets, volumes or network admission exist.

## Deliver the current stage

For a task, describe observable behavior and data preservation. In plans, map the changed boundaries to allowed and denied cases, recovery, prerequisites and rollback limits. During authorized changes test the affected paths on an isolated stand. In review report in Russian, separating repository, lab and installation evidence. State scope, revision or image identity if known, UTC interval, service, severity, expected and actual behavior, impact, safe next check and remaining uncertainty. Distinguish an observation from a suspected cause. During synchronization reconcile only verified changes with the specifications and runbooks. Keep approval and UI review order intact.
