import fs from 'node:fs';
import path from 'node:path';

/** Reads ports from the repo-root .env, so tests follow the machine's setup. */
function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, '../../../.env');
  const out: Record<string, string> = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

const env = readRootEnv();
export const CLIENT_PORT = Number(process.env.CLIENT_PORT || env.CLIENT_PORT || 4000);
export const SERVER_PORT = Number(process.env.SERVER_PORT || env.SERVER_PORT || 4001);
export const CLIENT_URL = `http://localhost:${CLIENT_PORT}`;
export const API_URL = `http://localhost:${SERVER_PORT}`;
export const TENANT_ID = '00000000-0000-0000-0000-000000000001';
export const PASSWORD = 'password123';

/** Run id used to name created data: E2E {RUN} … */
export const RUN = process.env.RUN || new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})/, '$1-');

export type Persona = 'system' | 'tenant' | 'owner' | 'manager' | 'reception' | 'therapist' | 'customer';

export const ACCOUNTS: Record<Persona, { email: string; role: string }> = {
  system: { email: 'system@daystream.test', role: 'system_admin' },
  tenant: { email: 'tenant@daystream.test', role: 'tenant_owner' },
  owner: { email: 'owner@transcend.test', role: 'business_owner' },
  manager: { email: 'manager@transcend.test', role: 'manager' },
  reception: { email: 'reception@transcend.test', role: 'reception' },
  therapist: { email: 'therapist@transcend.test', role: 'therapist' },
  customer: { email: 'customer@transcend.test', role: 'customer' },
};

export const stateFile = (p: Persona) => path.resolve(__dirname, `../.auth/${p}.json`);
