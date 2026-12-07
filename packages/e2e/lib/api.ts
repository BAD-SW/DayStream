import { API_URL } from './env';
import { tokenOf } from './fixtures';
import type { Persona } from './env';

export const BIZ = '00000000-0000-0000-0000-000000000002';

/** API call as a persona (or anonymous with null). Returns status, body and body.data. */
export async function api(who: Persona | null, method: string, url: string, body?: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (who) headers.Authorization = `Bearer ${tokenOf(who)}`;
  const res = await fetch(url.startsWith('http') ? url : `${API_URL}/api/v1${url}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let b: any; try { b = JSON.parse(text); } catch { b = text; }
  return { s: res.status, b, d: b?.data };
}
