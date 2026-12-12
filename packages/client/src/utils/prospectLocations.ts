/**
 * Unique locations among prospects (owner, 11 Dec 2026): a territory's prospect count can include
 * several businesses at one address (chair renters, old listings), so the prospect list shows how
 * many distinct addresses those prospects are at, next to the count.
 *
 * Addresses are compared as the server's de-duplication compares them (normalizeAddress in
 * packages/server/src/services/prospect-dedup.ts): lower case, no punctuation, common street
 * abbreviations spelled out, so "4 S Main St" and "4 S Main ST" are one location. A suite or unit
 * number stays part of the address. A prospect with no address is placed by its map position
 * (about 11 m), or counts on its own when it has none.
 */

const STREET_ABBR: Record<string, string> = {
  rd: 'road', st: 'street', ave: 'avenue', av: 'avenue', blvd: 'boulevard', dr: 'drive',
  ln: 'lane', ct: 'court', pl: 'place', hwy: 'highway', pkwy: 'parkway', ste: 'suite',
  n: 'north', s: 'south', e: 'east', w: 'west',
};

export function normalizeAddress(addr: string | null | undefined): string {
  if (!addr) return '';
  return String(addr)
    .toLowerCase()
    .replace(/[.,#]/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => STREET_ABBR[w] ?? w)
    .join(' ')
    .trim();
}

export interface LocatedProspect {
  id: string;
  address?: string | null;
  city?: string | null;
  lat?: number | string | null;
  lng?: number | string | null;
}

/** The key that decides whether two prospects are at the same location. */
export function locationKey(p: LocatedProspect): string {
  const address = normalizeAddress(p.address);
  // The city keeps "4 Main St" in one town apart from "4 Main St" in the next.
  if (address) return `a:${address}|${normalizeAddress(p.city)}`;
  const lat = Number(p.lat);
  const lng = Number(p.lng);
  if (p.lat != null && p.lng != null && Number.isFinite(lat) && Number.isFinite(lng)) {
    return `p:${lat.toFixed(4)},${lng.toFixed(4)}`;
  }
  return `id:${p.id}`;
}

export function countLocations(prospects: readonly LocatedProspect[]): number {
  return new Set(prospects.map(locationKey)).size;
}
