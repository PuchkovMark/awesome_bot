import { createHash } from 'node:crypto';
import { bridge, requireValue, roleNames, routePolicy } from './installation.mjs';

const private4 = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '168.63.129.16',
];
const special6 = ['2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20'];

function chain(name, rules, hook) {
  return [
    ' chain ' + name + ' {',
    ...(hook ? ['  type filter hook ' + hook + ' priority -10; policy accept;'] : []),
    ...rules.map((rule) => '  ' + rule),
    ' }',
  ];
}

export function policy(site, links, routes) {
  const paths = routePolicy(site, links, routes);
  const table = 'penek_' + site.prefix;
  const owner = 'owner_' + createHash('sha256').update(site.project).digest('hex').slice(0, 24);
  const input = [],
    forward = [];
  for (const role of roleNames) {
    for (const name of [bridge(site, role), site.legacy[role]].filter(Boolean)) {
      const from = 'iifname "' + name + '" ';
      // Только Neighbor Discovery с локального канала. Не открывать ICMP echo или host TCP.
      for (const kind of ['nd-neighbor-solicit', 'nd-neighbor-advert'])
        input.push(from + 'ip6 hoplimit 255 icmpv6 type ' + kind + ' counter accept');
      if (role === 'cabinet')
        input.push(from + 'ct direction reply ct state established tcp sport 5174 counter accept');
      input.push(from + 'counter drop');
      forward.push(from + 'jump outgoing');
    }
  }
  const outgoing = [
    'ct status dnat counter drop',
    'ct state invalid counter drop',
    'ip6 daddr != 2000::/3 counter drop',
  ];
  for (const [proto, part, blocked] of [
    ['ip', paths.ipv4, private4],
    ['ip6', paths.ipv6, special6],
  ]) {
    for (const subnet of new Set([...blocked, ...part.closed]))
      outgoing.push(proto + ' daddr ' + subnet + ' counter drop');
  }
  // Повторяем проверки на каждом пакете, включая ранее установленные соединения.
  for (const [proto, family, part] of [
    ['ip', 'ipv4', paths.ipv4],
    ['ip6', 'ipv6', paths.ipv6],
  ]) {
    const external = 'oifname "' + part.uplink + '" ';
    for (const dns of part.dns)
      for (const transport of ['udp', 'tcp'])
        outgoing.push(
          external + proto + ' daddr ' + dns + ' ' + transport + ' dport 53 counter accept',
        );
    outgoing.push(external + 'meta nfproto ' + family + ' tcp dport 443 counter accept');
  }
  outgoing.push('counter drop');
  const source = [
    'table inet ' + table + ' {',
    ...chain(owner, []),
    ...chain('outgoing', outgoing),
    ...chain('to_host', input, 'input'),
    ...chain('through_host', forward, 'forward'),
    '}',
    '',
  ].join('\n');
  return { table, owner, source };
}

// nft проверяет весь пакет перед заменой. Сторонние таблицы в него не попадают.
// При ошибке сверки после успешной транзакции возвращаем ровно предыдущую свою таблицу.
export function reconcile(candidate, backend, apply = false) {
  const { table, owner, source } = candidate;
  const before = backend.read(table);
  if (before)
    requireValue(
      before.includes('chain ' + owner + ' {'),
      'Именем таблицы владеет другая установка.',
    );
  const expected = backend.canonical(source, table);
  requireValue(
    expected && expected.includes('chain ' + owner + ' {'),
    'Не удалось сверить кандидата.',
  );
  if (expected === before) return false;
  requireValue(apply, 'Фактические правила не соответствуют установке.');
  const remove = 'delete table inet ' + table + '\n';
  const transaction = (before ? remove : '') + source;
  backend.check(transaction);
  backend.replace(transaction);
  try {
    requireValue(backend.read(table) === expected, 'Проверка после применения не прошла.');
  } catch (error) {
    if (before) {
      backend.check(remove + before);
      backend.replace(remove + before);
      requireValue(backend.read(table) === before, 'Не удалось подтвердить возврат защиты.');
    }
    throw error;
  }
  return true;
}
