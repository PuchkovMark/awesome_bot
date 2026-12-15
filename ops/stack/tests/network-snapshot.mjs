import site from '../network/example.json' with { type: 'json' };
import {
  bridge,
  roleNames,
  key,
  driverName,
  marker,
  markerTarget,
} from '../network/installation.mjs';
export function snapshot() {
  const links = [{ ifname: 'wan0', flags: ['UP'] }];
  const routes = {
    ipv4: [
      { dev: 'wan0', dst: 'default', gateway: '192.0.2.1' },
      { dev: 'wg0', dst: '23.184.0.0/24' },
    ],
    ipv6: [
      { dev: 'wan0', dst: 'default', gateway: 'fe80::1' },
      { dev: 'wg0', dst: '2600:184::/48' },
    ],
  };
  const docker = { networks: [], containers: [] };
  for (const role of roleNames) {
    const net = key(role),
      name = site.project + '_' + net;
    const labels = { 'com.docker.compose.project': site.project };
    links.push({ ifname: bridge(site, role), linkinfo: { info_kind: 'bridge' } });
    docker.networks.push({
      Id: net,
      Name: name,
      Options: { [driverName]: bridge(site, role) },
      Driver: 'bridge',
      EnableIPv6: true,
      Containers: { [role]: {} },
      Labels: { ...labels, 'com.docker.compose.network': net },
    });
    docker.containers.push({
      Id: role,
      Config: { User: '1000:1000', Labels: { ...labels, 'com.docker.compose.service': role } },
      privileged: false,
      add: null,
      drop: ['ALL'],
      readOnly: true,
      ports: role === 'cabinet' ? { '5174/tcp': [{ HostIp: '127.0.0.1' }] } : {},
      mounts: [{ Destination: markerTarget, Source: marker(site, role), Type: 'bind', RW: false }],
      NetworkSettings: { Networks: { [name]: { NetworkID: net } } },
    });
  }
  return { site: structuredClone(site), links, routes, docker };
}
