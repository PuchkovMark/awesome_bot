import { isIP } from 'node:net';

export const roles = { gateway: 'vk', penek: 'bot', openclaw: 'claw', cabinet: 'web' };
export const roleNames = Object.keys(roles);
export const key = (role) => (role === 'gateway' ? 'vk' : role);
export const bridge = (site, role) => site.prefix + '-' + roles[role];
export const marker = (site, role) => '/run/penek-network/' + site.project + '/' + role + '.json';
export const driverName = 'com.docker.network.bridge.name';
export const markerTarget = '/run/stack-admission.json';

export function requireValue(ok, reason) {
  if (!ok) throw Error(reason);
}
function exact(obj, fields) {
  return (
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    Object.keys(obj).length === fields.length &&
    fields.every((f) => Object.hasOwn(obj, f))
  );
}

function address(ip, family) {
  return typeof ip === 'string' && !ip.includes('%') && isIP(ip) === family;
}
export function network(subnet, family) {
  requireValue(typeof subnet === 'string', 'Нет адреса сети.');
  const [ip, bits, ...extra] = subnet.split('/');
  requireValue(
    address(ip, family) &&
      extra.length === 0 &&
      (bits === undefined ||
        (/^[1-9][0-9]{0,2}$/.test(bits) && +bits <= (family === 4 ? 32 : 128))),
    'Некорректное направление IPv' + family + '.',
  );
  return subnet;
}

export function installation(site, others = []) {
  requireValue(
    exact(site, ['project', 'prefix', 'ipv4', 'ipv6', 'legacy']) &&
      typeof site.project === 'string' &&
      /^[a-z0-9][a-z0-9_-]{0,62}$/.test(site.project) &&
      typeof site.prefix === 'string' &&
      /^[a-z][a-z0-9]{0,9}$/.test(site.prefix),
    'Проверьте имя проекта и короткий префикс мостов.',
  );
  requireValue(
    site.legacy &&
      !Array.isArray(site.legacy) &&
      typeof site.legacy === 'object' &&
      Object.entries(site.legacy).every(
        ([r, b]) => roleNames.includes(r) && typeof b === 'string' && /^br-[a-f0-9]{12}$/.test(b),
      ) &&
      new Set(Object.values(site.legacy)).size === Object.keys(site.legacy).length,
    'Неверные прежние мосты.',
  );
  for (const other of others) {
    requireValue(
      site.project !== other.project &&
        site.prefix !== other.prefix &&
        !Object.values(site.legacy).some((b) => Object.values(other.legacy).includes(b)),
      'Есть другая установка с этим именем или мостами.',
    );
  }
  for (const n of [4, 6]) {
    const part = site['ipv' + n];
    requireValue(
      exact(part, ['uplink', 'closed', 'dns']) &&
        typeof part.uplink === 'string' &&
        /^[a-zA-Z0-9][.a-zA-Z0-9_-]{0,14}$/.test(part.uplink) &&
        part.uplink !== 'lo' &&
        Array.isArray(part.closed) &&
        Array.isArray(part.dns) &&
        part.dns.every((ip) => address(ip, n)),
      'Проверьте маршрутизацию IPv' + n + '.',
    );
    for (const subnet of part.closed) network(subnet, n);
  }
  return site;
}

// Закрываем и явно маршрутизируемые публичные сети (в т.ч. VPN), а не только RFC 1918.
// Локальные адреса хоста закрывает INPUT, сети новых мостов — проверка исходящего интерфейса.
export function routePolicy(site, links, routes) {
  installation(site);
  const policy = {};
  for (const n of [4, 6]) {
    const family = 'ipv' + n;
    const { uplink, closed, dns } = site[family];
    const list = routes[family];
    const physical = links.find((l) => l.ifname === uplink);
    requireValue(
      physical?.flags?.includes('UP') &&
        physical.linkinfo?.info_kind !== 'bridge' &&
        Array.isArray(list) &&
        list.length > 0,
      'Нет канала IPv' + n + '.',
    );
    const defaults = list.filter((r) => r.dst === 'default');
    requireValue(
      defaults.length &&
        defaults.every(
          (r) =>
            r.dev === uplink &&
            !r.nexthops &&
            (!r.type || r.type === 'unicast') &&
            !r.flags?.includes('linkdown'),
        ) &&
        defaults.some((r) => !r.table || r.table === 'main'),
      'Неоднозначный внешний маршрут IPv' + n + '.',
    );
    const destinations = new Set(closed);
    for (const r of list) {
      requireValue(typeof r.dst === 'string', 'Неполный снимок маршрутов.');
      if (
        r.dst === 'default' ||
        r.table === 'local' ||
        ['local', 'broadcast', 'multicast'].includes(r.type)
      )
        continue;
      // Маршруты остальных мостов не могут пройти проверку oifname.
      if (links.some((l) => l.ifname === r.dev && l.linkinfo?.info_kind === 'bridge')) continue;
      destinations.add(network(r.dst, n));
    }
    for (const r of defaults) if (r.gateway) destinations.add(network(r.gateway, n));
    policy[family] = { uplink, closed: [...destinations].sort(), dns };
  }
  return policy;
}

export function checkCompose(site, model) {
  requireValue(
    model.name === site.project &&
      exact(model.services, roleNames) &&
      exact(model.networks, roleNames.map(key)),
    'Неверный состав Compose.',
  );
  for (const role of roleNames) {
    const service = model.services[role],
      net = model.networks[key(role)];
    const mounts = service.volumes.filter((v) => v.target === markerTarget);
    requireValue(
      exact(service.networks, [key(role)]) &&
        !service.network_mode &&
        net.name === site.project + '_' + key(role) &&
        net.enable_ipv6 === true &&
        !net.external &&
        net.driver_opts?.[driverName] === bridge(site, role) &&
        net.driver_opts['com.docker.network.bridge.enable_icc'] === 'false' &&
        !service.privileged &&
        !service.cap_add &&
        service.cap_drop?.includes('ALL') &&
        !service.volumes.some((mount) => mount.target.includes('docker.sock')) &&
        service.environment.STACK_INSTALLATION_ID === site.project &&
        service.environment.STACK_NETWORK_PREFIX === site.prefix &&
        mounts.length === 1 &&
        mounts[0].type === 'bind' &&
        mounts[0].source === marker(site, role) &&
        mounts[0].read_only === true &&
        !mounts[0].bind?.create_host_path,
      'Не совпадают настройки Compose для ' + role + '.',
    );
  }
}

const label = (obj, field) => obj.Labels?.['com.docker.compose.' + field];

function checkRuntime(site, role, c) {
  const mounts = c.mounts.filter((m) => m.Destination === markerTarget);
  const ports = c.ports ?? {};
  const web = ports['5174/tcp'];
  requireValue(
    c.Config.User === '1000:1000' &&
      c.privileged === false &&
      !c.add?.length &&
      c.drop?.includes('ALL') &&
      c.readOnly === true &&
      !c.mounts.some(
        (m) => m.Source.endsWith('/docker.sock') || m.Destination.endsWith('/docker.sock'),
      ) &&
      mounts.length === 1 &&
      mounts[0].Source === marker(site, role) &&
      mounts[0].Type === 'bind' &&
      mounts[0].RW === false &&
      Object.keys(ports).length === Number(role === 'cabinet') &&
      (role !== 'cabinet' || (web?.length === 1 && web[0].HostIp === '127.0.0.1')),
    'Проверьте права, публикацию порта и монтирование допуска для ' + role + '.',
  );
}

// До Docker при загрузке допустимы отсутствующие мосты, но не совпадения с чужим интерфейсом.
// В режиме live сверяем активные конечные точки и все сети каждого контейнера.
export function checkBridges(site, links, docker, live = false) {
  const expected = new Set(
    roleNames.flatMap((r) => [bridge(site, r), site.legacy[r]]).filter(Boolean),
  );
  const seen = new Set();
  for (const net of docker?.networks ?? []) {
    const name = net.Options?.[driverName] ?? 'br-' + net.Id.slice(0, 12);
    const own = label(net, 'project') === site.project;
    if (!expected.has(name) && !own) continue;
    const role = roleNames.find((r) => bridge(site, r) === name || site.legacy[r] === name);
    requireValue(
      own &&
        role &&
        !seen.has(name) &&
        label(net, 'network') === key(role) &&
        net.Name === site.project + '_' + key(role) &&
        net.Driver === 'bridge',
      'Конфликт владельца сети или имени моста.',
    );
    seen.add(name);
    const endpoints = Object.keys(net.Containers ?? {});
    requireValue(
      endpoints.length <= 1 &&
        (!live ||
          (endpoints.length === 1 && name === bridge(site, role) && net.EnableIPv6 === true)),
      'Лишнее или отсутствующее подключение.',
    );
    for (const id of endpoints) {
      const c = docker.containers.find((c) => c.Id === id);
      requireValue(
        c &&
          label(c.Config, 'project') === site.project &&
          label(c.Config, 'service') === role &&
          exact(c.NetworkSettings.Networks, [net.Name]) &&
          c.NetworkSettings.Networks[net.Name].NetworkID === net.Id,
        'Не совпадают роль и подключение.',
      );
      if (live) checkRuntime(site, role, c);
    }
  }
  if (live)
    requireValue(
      seen.size === 4 &&
        docker.containers.filter((c) => label(c.Config, 'project') === site.project).length === 4,
      'Для проверки нужны четыре действующие роли.',
    );
  for (const name of expected) {
    const link = links.find((l) => l.ifname === name);
    requireValue(
      link ? seen.has(name) && link.linkinfo?.info_kind === 'bridge' : !seen.has(name),
      'Интерфейс занят или не принадлежит установке.',
    );
  }
}
