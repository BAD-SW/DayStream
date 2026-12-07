import { API_URL } from './env';
import fs from 'node:fs';
import { stateFile } from './env';
import type { Persona } from './env';

export const BIZ = '00000000-0000-0000-0000-000000000002';

/**
 * A valid access token for a persona's saved session. An expired one is refreshed through
 * /auth/refresh and both new tokens are written back to the saved session, so the browser
 * session stays valid too (the refresh token rotates).
 */
export async function freshToken(p: Persona): Promise<string> {
  const file = stateFile(p);
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ls = state.origins[0].localStorage as { name: string; value: string }[];
  const get = (n: string) => ls.find((x) => x.name === n)?.value || '';
  const access = get('access_token');
  const exp = JSON.parse(Buffer.from(access.split('.')[1], 'base64').toString()).exp * 1000;
  if (exp > Date.now() + 60_000) return access;
  const res = await fetch(`${API_URL}/api/v1/auth/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: get('refresh_token') }) });
  if (res.status !== 200) throw new Error(`refresh ${p}: ${res.status}`);
  const d = (await res.json()).data;
  for (const [n, v] of [['access_token', d.access_token], ['refresh_token', d.refresh_token]]) {
    const item = ls.find((x) => x.name === n); if (item) item.value = v; else ls.push({ name: n, value: v });
  }
  fs.writeFileSync(file, JSON.stringify(state, null, 1));
  return d.access_token;
}

/** API call as a persona (or anonymous with null). Returns status, body and body.data. */
export async function api(who: Persona | null, method: string, url: string, body?: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (who) headers.Authorization = `Bearer ${await freshToken(who)}`;
  const res = await fetch(url.startsWith('http') ? url : `${API_URL}/api/v1${url}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let b: any; try { b = JSON.parse(text); } catch { b = text; }
  return { s: res.status, b, d: b?.data };
}
