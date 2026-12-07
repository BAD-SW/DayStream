import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { app } from '../src/app';
import http from 'http';
import * as authService from '../src/services/auth.service';
import { adminPool } from '../src/db/pool';
import { removeTestData } from './helpers/cleanup';

// Each person's own date and time formats (profile preference 'display.formats').

const TENANT_ID = '00000000-0000-0000-0000-000000000001';
const EMAIL = 'display-formats-test@example.com';
let token: string;
let businessId: string;

function request(method: string, path: string, body?: object): Promise<{ statusCode: number; body: { data?: unknown; error?: string } }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address() as { port: number };
      const data = body ? JSON.stringify(body) : undefined;
      const req = http.request({
        hostname: 'localhost', port, path, method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) },
      }, (res) => {
        let d = ''; res.on('data', (c) => (d += c));
        res.on('end', () => { server.close(); resolve({ statusCode: res.statusCode!, body: JSON.parse(d || '{}') }); });
      });
      req.on('error', (err) => { server.close(); reject(err); });
      if (data) req.write(data); req.end();
    });
  });
}

describe('Display formats preference', () => {
  beforeAll(async () => {
    businessId = (await adminPool.query(
      `INSERT INTO sys_businesses (tenant_id, name, slug, status) VALUES ($1, 'Display Formats Test Biz', 'display-formats-test-biz', 'active')
       ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [TENANT_ID])).rows[0].id;
    const { rows } = await adminPool.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status, persona)
       VALUES ($1, $3, $2, 'Formats', 'Tester', 'hashed', 'therapist', 'active', 'business')
       ON CONFLICT (tenant_id, email) DO UPDATE SET status = 'active', business_id = EXCLUDED.business_id RETURNING id`, [TENANT_ID, EMAIL, businessId]);
    token = authService.generateAccessToken(rows[0].id, TENANT_ID, 'therapist', ['bookings:read']);
  });
  afterAll(() => removeTestData({ businessIds: [businessId], userEmails: [EMAIL] }));

  it('saves, reads and clears the formats', async () => {
    const value = { time: '12', date: 'dmy', week_start: 0 };
    expect((await request('PUT', '/api/v1/profile/preferences/display.formats', { value })).statusCode).toBe(200);
    expect((await request('GET', '/api/v1/profile/preferences/display.formats')).body.data).toEqual(value);
    expect((await request('PUT', '/api/v1/profile/preferences/display.formats', { value: null })).statusCode).toBe(200);
    expect((await request('GET', '/api/v1/profile/preferences/display.formats')).body.data).toBeNull();
  });

  it('refuses a format it does not know', async () => {
    for (const value of [{ time: '13', date: 'dmy', week_start: 1 }, { time: 'auto', date: 'dym', week_start: 1 }, { time: 'auto', date: 'auto', week_start: 3 }]) {
      expect((await request('PUT', '/api/v1/profile/preferences/display.formats', { value })).statusCode).toBe(400);
    }
  });
});
