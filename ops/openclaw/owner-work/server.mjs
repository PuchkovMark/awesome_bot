import { stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { ownerDatabase, workPool } from './database.mjs';
import { reviewedCatalog } from './catalog.mjs';
import { rpc, serve } from './http.mjs';
const pool = workPool();
await pool.query('SELECT 1 FROM control.requests LIMIT 0');
const db = ownerDatabase(pool, reviewedCatalog(), (op, d, a) =>
  rpc({ socketPath: '/run/awesome-owner-runner/runner.sock' }, '/v1/call', {
    operation: op,
    ...a,
    fingerprint: d.fingerprint,
  }),
);
const privateDirectory = '/run/awesome-owner-operator';
if (existsSync(privateDirectory + '/.restore-in-progress')) throw Error('restore_in_progress');
const dir = await stat(privateDirectory);
if (dir.uid !== process.getuid() || (dir.mode & 0o077) !== 0)
  throw Error('private_directory_required');
await serve(privateDirectory + '/owner.sock', db.operator);
await db.call('mcp_catalog', {});
await serve({ port: 8110, host: '0.0.0.0' }, db.call);
