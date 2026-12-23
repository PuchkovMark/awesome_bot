# Read-only Docker diagnostics

Use only when a running installation or supplied runtime evidence is in scope. Follow the [project access limits](../../../../docs/audit/prompts/container-isolation-audit-prompt.md#сначала-установи-границы-проверки). A request for a static review stays offline.

## Select one target

Establish which host or Docker context, Compose project, role and time interval the user means from authorized information. Check for a remote or shared daemon and distinguish a lab, a legacy installation and the four-service deployment. Do not assume the default context, project name or most recent container is the target. If identity is uncertain, defer the affected query. Never change contexts, elevate privileges or connect to another host to work around a denial.

Use only allowed, filtered metadata. Do not print full inspect or Compose models, environment values, command lines, secret files, host paths, private IDs or raw logs. Do not start processes inside containers, run probes, stop services, change networks, build images, prune resources, open databases, copy workspaces or trigger backups during this audit. Work with existing sanitized telemetry for application details.

## Collect narrow observations

These Bash examples require preselected values. Use them independently. First list the scoped services including stopped ones. Choose an ID only from that result, checking both labels against the intended project and role. If the result is empty, do not broaden the search. Keep IDs local and report roles.

```bash
docker --context "${context:?}" container ls --all --no-trunc \
  --filter "label=com.docker.compose.project=${project:?}" \
  --format '{{.ID}} {{.Label "com.docker.compose.service"}} {{.State}}'
```

For a single selected container, read state without health log contents or process arguments. Compare the immutable image ID locally to the expected artifact if available. For topology, inspect mount destinations and write mode without host sources. Compare network membership to the intended role locally. Report only the relevant match or mismatch.

```bash
docker --context "${context:?}" container inspect --format \
  '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}} restarts={{.RestartCount}} start={{.State.StartedAt}} end={{.State.FinishedAt}} image={{.Image}}' "${id:?}"
docker --context "${context:?}" container inspect --format \
  '{{range .Mounts}}{{.Type}} {{.Destination}} rw={{.RW}} {{end}}{{range $network, $settings := .NetworkSettings.Networks}}network={{$network}} {{end}}' "${id:?}"
```

For a running container, sample [resource statistics](https://docs.docker.com/reference/cli/docker/container/stats/) over a bounded interval. Keep the nonempty ID guard. Omitting the target can return unrelated containers.

```bash
docker --context "${context:?}" container stats --no-stream \
  --format 'cpu={{.CPUPerc}} memory={{.MemUsage}} share={{.MemPerc}} pids={{.PIDs}} io={{.BlockIO}} net={{.NetIO}}' "${id:?}"
```

## Diagnose the symptom

**The site opens, but bot data is missing.** The cabinet's Compose health check uses `/healthz`. Check existing sanitized [cabinet readiness evidence](../../../../backend/src/server.ts) for `/readyz` or `cabinet_readiness`. A working page and HTTP 503 on the readiness check can coexist. Trace the [cabinet-to-bot connection](../../../../docs/guide/cabinet.md#кабинет-владельца-в-docker) through the `penek-cabinet` socket volume and shared group 20182 in the base model. Compare both services, the bot supervisor and any existing compatibility status. Consult gateway evidence separately if VK delivery is affected. Do not send a fresh probe in a metadata-only audit.

| Symptom | Reasoning and next evidence |
| --- | --- |
| Container keeps restarting | Correlate creation and start times, restart count, exit code, OOM flag and the deployment timeline. Recreating the container can reset counters. Exit 137 alone does not prove an OOM kill. Check startup admission, settings, expected store identity and process state before suggesting recreation. |
| Running but unhealthy | Compare probe, start period, last transition and observed service result. Check the [operator](../../../../ops/stack/runtime/operator.mjs) for the distinction between a live supervisor and a running bot. Distinguish cabinet HTTP readiness, gateway VK connectivity and attached bot readiness. A healthy probe is only evidence of what it tested. |
| Cannot communicate | Trace the intended Unix socket and group permissions or the permitted external route. Verify mount and listener roles. Request existing [network verification evidence](../../../../ops/stack/network/README.md#запуск-и-контроль) for the current boot. Do not connect isolated services to a shared network as a diagnostic shortcut. |
| CPU or memory spike | Compare multiple samples against configured limits and the same workload, including background tasks and restarts. Distinguish sustained growth from a transient peak. A host-sized memory limit may mean no dedicated container cap. |
| Disk growth | Separate image layers, writable layer, build cache, logs, named volumes and bind mounts. Block I/O counters represent transfers, not occupied space. Compare authorized aggregate capacity and growth measurements. If unavailable, mark usage unknown. Never infer reclaimability from a volume being detached. |
| State appears missing after update | Compare project identity, image, mount type, expected target and installation markers. Preserve both sets for reconciliation. Never initialize a blank store, attach a working database elsewhere or delete a volume to test a hypothesis. |

Report time-bounded observations, gaps and a way to reproduce on the isolated stand. For mutation risks consult the [Docker command guardrails](https://github.com/docker/skills/blob/main/skills/docker-destructive-guardrails/SKILL.md) as background only. No destructive command is part of this diagnostic workflow.
