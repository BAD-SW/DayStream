import { describe, it, expect } from 'vitest';
import { countLocations, normalizeAddress } from './prospectLocations';

describe('prospect locations', () => {
  it('treats differently written forms of one address as the same', () => {
    expect(normalizeAddress('4 S Main St')).toBe(normalizeAddress('4 S Main ST'));
    expect(normalizeAddress('636 N French Rd.')).toBe(normalizeAddress('636 north french road'));
  });

  it('counts businesses at one address once (the Portville example)', () => {
    const list = [
      { id: '1', address: '4 S Main St', city: 'Portville' },
      { id: '2', address: '4 S Main St', city: 'Portville' },
      { id: '3', address: '4 S Main ST', city: 'Portville' },
      { id: '4', address: '14 S Main St', city: 'Portville' },
      { id: '5', address: '14 S Main St', city: 'Portville' },
      { id: '6', address: '1323 Olean-Portville Rd', city: 'Portville' },
    ];
    expect(countLocations(list)).toBe(3);
  });

  it('keeps the same street address in different cities apart', () => {
    expect(countLocations([
      { id: '1', address: '4 Main St', city: 'Portville' },
      { id: '2', address: '4 Main St', city: 'Olean' },
    ])).toBe(2);
  });

  it('keeps suites apart', () => {
    expect(countLocations([
      { id: '1', address: '120 Main St Suite 4', city: 'Olean' },
      { id: '2', address: '120 Main St Ste 7', city: 'Olean' },
    ])).toBe(2);
  });

  it('places prospects without an address by map position, and counts those with neither on their own', () => {
    expect(countLocations([
      { id: '1', address: null, lat: 42.03871, lng: -78.34012 },
      { id: '2', address: '', lat: '42.03869', lng: '-78.34009' },
      { id: '3', address: null, lat: null, lng: null },
      { id: '4', address: null },
    ])).toBe(3);
  });
});
