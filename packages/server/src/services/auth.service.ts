import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { pool, adminPool } from '../db/pool';
import { tenantQuery } from '../db/tenant-query';
import { logger } from '../middleware/logger';
import { JwtPayload } from '../auth/middleware';
import { findOrCreatePerson, recordLogin } from './person-identity.service';
import { msg } from '../i18n';

const SALT_ROUNDS = 12;
const ACCESS_TOKEN_EXPIRY = '24h';
const REFRESH_TOKEN_EXPIRY_DAYS = 7;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MINUTES = 15;
const PASSWORD_HISTORY_COUNT = 5;

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error(msg('errors:auth.jwtSecretEnvironmentVariableIsNot'));
  return secret;
}

// --- Password hashing ---

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, SALT_ROUNDS);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

// --- Token generation ---

export function generateAccessToken(userId: string, tenantId: string, role: string, permissions: string[]): string {
  const payload: Partial<JwtPayload> = {
    sub: userId,
    tid: tenantId,
    role,
    permissions,
    jti: crypto.randomUUID(),
  };
  return jwt.sign(payload, getJwtSecret(), { expiresIn: ACCESS_TOKEN_EXPIRY });
}

export function generateRefreshToken(): string {
  return crypto.randomBytes(64).toString('hex');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// --- User lookup ---

export async function findUserByEmail(email: string, tenantId?: string) {
  if (tenantId) {
    const { rows } = await tenantQuery(tenantId,
      'SELECT * FROM usr_users WHERE email = $1 AND tenant_id = $2',
      [email, tenantId],
    );
    return rows[0] || null;
  }
  // System user lookup (no tenant)
  const { rows } = await adminPool.query(
    'SELECT * FROM usr_users WHERE email = $1 AND tenant_id IS NULL',
    [email],
  );
  return rows[0] || null;
}

/**
 * Resolve an active user by email, tenant-scoped first and then falling back to
 * a cross-tenant email lookup — mirroring the resilient resolution loginUser
 * uses. The login screen currently passes a hardcoded seed tenant, so a user
 * whose real tenant differs would otherwise not be found. Used by the
 * forgot-password flow so a reset email is sent regardless of which tenant the
 * caller's screen assumed.
 */
export async function findActiveUserByEmailAnyTenant(email: string, tenantId?: string) {
  const scoped = await findUserByEmail(email, tenantId);
  if (scoped) return scoped;
  const { rows } = await adminPool.query(
    "SELECT * FROM usr_users WHERE email = $1 AND status = 'active' LIMIT 1",
    [email],
  );
  return rows[0] || null;
}

export async function findUserById(userId: string) {
  // This needs to work without tenant context for refresh token flow
  // Use adminPool since we're looking up by PK
  const { rows } = await adminPool.query('SELECT * FROM usr_users WHERE id = $1', [userId]);
  return rows[0] || null;
}

// --- User permissions ---

export async function getUserPermissions(userId: string, tenantId?: string): Promise<string[]> {
  const query = tenantId
    ? `SELECT DISTINCT jsonb_array_elements_text(r.permissions) AS permission
       FROM usr_user_roles ur
       JOIN usr_roles r ON ur.role_id = r.id
       WHERE ur.user_id = $1 AND ur.tenant_id = $2`
    : `SELECT DISTINCT jsonb_array_elements_text(r.permissions) AS permission
       FROM usr_user_roles ur
       JOIN usr_roles r ON ur.role_id = r.id
       WHERE ur.user_id = $1 AND ur.tenant_id IS NULL`;
  const params = tenantId ? [userId, tenantId] : [userId];
  const { rows } = await adminPool.query(query, params);
  return rows.map((r) => r.permission);
}

export async function getUserRole(userId: string, tenantId?: string): Promise<string> {
  const query = tenantId
    ? `SELECT r.name FROM usr_user_roles ur
       JOIN usr_roles r ON ur.role_id = r.id
       WHERE ur.user_id = $1 AND ur.tenant_id = $2
       ORDER BY r.created_at ASC LIMIT 1`
    : `SELECT r.name FROM usr_user_roles ur
       JOIN usr_roles r ON ur.role_id = r.id
       WHERE ur.user_id = $1 AND ur.tenant_id IS NULL
       ORDER BY r.created_at ASC LIMIT 1`;
  const params = tenantId ? [userId, tenantId] : [userId];
  const { rows } = await adminPool.query(query, params);
  return rows[0]?.name || 'customer';
}

// --- Account lockout ---

export async function isAccountLocked(email: string, tenantId: string): Promise<boolean> {
  const cutoff = new Date(Date.now() - LOCKOUT_DURATION_MINUTES * 60 * 1000);
  const { rows } = await adminPool.query(
    `SELECT COUNT(*) AS count FROM usr_login_attempts
     WHERE email = $1 AND tenant_id = $2 AND success = false AND attempted_at > $3`,
    [email, tenantId, cutoff.toISOString()],
  );
  return parseInt(rows[0].count, 10) >= MAX_FAILED_ATTEMPTS;
}

export async function recordLoginAttempt(email: string, tenantId: string, ip: string, success: boolean): Promise<void> {
  await adminPool.query(
    'INSERT INTO usr_login_attempts (email, tenant_id, ip_address, success) VALUES ($1, $2, $3, $4)',
    [email, tenantId, ip, success],
  );
}

export async function clearLoginAttempts(email: string, tenantId: string): Promise<void> {
  const cutoff = new Date(Date.now() - LOCKOUT_DURATION_MINUTES * 60 * 1000);
  await adminPool.query(
    'DELETE FROM usr_login_attempts WHERE email = $1 AND tenant_id = $2 AND attempted_at > $3',
    [email, tenantId, cutoff.toISOString()],
  );
}

// --- Refresh tokens ---

export async function storeRefreshToken(
  userId: string, token: string, deviceInfo: string, ip: string,
): Promise<void> {
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
  await adminPool.query(
    `INSERT INTO usr_refresh_tokens (user_id, token_hash, device_info, ip_address, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, hashToken(token), deviceInfo || null, ip || null, expiresAt.toISOString()],
  );
}

export async function validateRefreshToken(token: string) {
  const hash = hashToken(token);
  const { rows } = await adminPool.query(
    `SELECT * FROM usr_refresh_tokens
     WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()`,
    [hash],
  );
  return rows[0] || null;
}

export async function revokeRefreshToken(token: string): Promise<void> {
  const hash = hashToken(token);
  await adminPool.query(
    'UPDATE usr_refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1',
    [hash],
  );
}

export async function revokeAllUserTokens(userId: string): Promise<void> {
  await adminPool.query(
    'UPDATE usr_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
    [userId],
  );
}

// --- Password reset tokens ---

const RESET_TOKEN_EXPIRY_MINUTES = 15;

/**
 * Create a password reset token for a user. Returns the RAW token (to email in
 * the link); only its SHA-256 hash is persisted. Any outstanding unused tokens
 * for the user are invalidated first so only the most recent link works.
 */
export async function createPasswordResetToken(userId: string): Promise<string> {
  await adminPool.query(
    `UPDATE usr_password_reset_tokens SET used_at = NOW()
      WHERE user_id = $1 AND used_at IS NULL`,
    [userId],
  );
  const rawToken = generateRefreshToken();
  const expiresAt = new Date(Date.now() + RESET_TOKEN_EXPIRY_MINUTES * 60 * 1000);
  await adminPool.query(
    `INSERT INTO usr_password_reset_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, $3)`,
    [userId, hashToken(rawToken), expiresAt.toISOString()],
  );
  return rawToken;
}

/**
 * Consume a reset token and set the user's new password. Validates the token is
 * unexpired and unused, updates the password (bcrypt), marks the token used,
 * records password history, and revokes existing sessions. Returns the user whose
 * password changed, or null if the token is invalid/expired/used.
 */
export async function resetPasswordWithToken(rawToken: string, newPassword: string): Promise<{ id: string; tenant_id: string } | null> {
  const tokenHash = hashToken(rawToken);
  const { rows } = await adminPool.query(
    `SELECT id, user_id FROM usr_password_reset_tokens
      WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()`,
    [tokenHash],
  );
  const tokenRow = rows[0];
  if (!tokenRow) return null;

  const passwordHash = await hashPassword(newPassword);
  await adminPool.query(
    'UPDATE usr_users SET password_hash = $1, updated_at = NOW() WHERE id = $2',
    [passwordHash, tokenRow.user_id],
  );
  await adminPool.query(
    'UPDATE usr_password_reset_tokens SET used_at = NOW() WHERE id = $1',
    [tokenRow.id],
  );
  await addToPasswordHistory(tokenRow.user_id, passwordHash);
  // Reset invalidates all existing sessions.
  await revokeAllUserTokens(tokenRow.user_id);
  const { rows: users } = await adminPool.query('SELECT id, tenant_id FROM usr_users WHERE id = $1', [tokenRow.user_id]);
  return users[0] || { id: tokenRow.user_id, tenant_id: '' };
}

// --- Password history ---

export async function addToPasswordHistory(userId: string, passwordHash: string): Promise<void> {
  await adminPool.query(
    'INSERT INTO usr_password_history (user_id, password_hash) VALUES ($1, $2)',
    [userId, passwordHash],
  );
}

export async function isPasswordInHistory(userId: string, password: string): Promise<boolean> {
  const { rows } = await adminPool.query(
    `SELECT password_hash FROM usr_password_history
     WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, PASSWORD_HISTORY_COUNT],
  );
  for (const row of rows) {
    if (await bcrypt.compare(password, row.password_hash)) {
      return true;
    }
  }
  return false;
}

// --- Registration ---

export async function registerUser(
  tenantId: string,
  businessId: string,
  email: string,
  password: string,
  firstName: string,
  lastName: string,
): Promise<{ user: any; accessToken: string; refreshToken: string }> {
  // Check existing
  const existing = await findUserByEmail(email, tenantId);
  if (existing) {
    throw new Error(msg('errors:auth.aUserWithThisEmailAlready'));
  }

  const passwordHash = await hashPassword(password);

  // The tenant's own Customer role; the first seed tenant uses the shared one (tenant_id NULL),
  // as staff.service.ts does for staff roles.
  const { rows: roleRows } = await adminPool.query<{ id: string }>(
    `SELECT id FROM usr_roles WHERE name = 'Customer' AND (tenant_id = $1 OR tenant_id IS NULL)
     ORDER BY (tenant_id IS NULL), is_system DESC, created_at LIMIT 1`,
    [tenantId],
  );
  if (!roleRows[0]) throw new Error(msg('errors:auth.tenantHasNoCustomerRole', { tenantId }));

  // Use adminPool for writes (RLS requires tenant context for select but admin for insert)
  // usr_users.business_id is NOT NULL (migration 037) — a self-registered customer account
  // belongs to the specific business they registered through (spec 38's widget flow).
  // One transaction: an account is made whole (with its password history and role) or not at all.
  const client = await adminPool.connect();
  let user: any;
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO usr_users (tenant_id, business_id, email, first_name, last_name, password_hash, role, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'customer', 'active')
       RETURNING id, tenant_id, business_id, email, first_name, last_name, role, status, created_at`,
      [tenantId, businessId, email, firstName, lastName, passwordHash],
    );
    user = rows[0];
    // Store in password history
    await client.query('INSERT INTO usr_password_history (user_id, password_hash) VALUES ($1, $2)', [user.id, passwordHash]);
    // Assign the tenant's Customer role
    await client.query(
      `INSERT INTO usr_user_roles (user_id, role_id, tenant_id) VALUES ($1, $2, $3)`,
      [user.id, roleRows[0].id, tenantId],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  // Generate tokens
  const permissions = await getUserPermissions(user.id, tenantId);
  const accessToken = generateAccessToken(user.id, tenantId, 'Customer', permissions);
  const refreshToken = generateRefreshToken();
  await storeRefreshToken(user.id, refreshToken, '', '');

  // Phase 46: someone who registers with a business is a person that business now knows, even
  // if they never go on to book. Never blocks a registration.
  if (businessId) {
    await findOrCreatePerson({
      businessId, tenantId, email, firstName, lastName,
      source: 'online_registration', userId: user.id, actorUserId: user.id,
    }).catch((err: any) => logger.warn('Could not create the person for a new registration', { error: err?.message }));
    await recordLogin(user.id).catch(() => undefined);
  }

  return { user, accessToken, refreshToken };
}

// --- Login ---

/** Why an account may not be used right now, or null when it may. */
export async function accountBlockReason(user: { id: string; status?: string; role?: string; persona?: string; tenant_id?: string | null; business_id?: string | null }): Promise<'inactive' | 'tenant_suspended' | 'business_archived' | null> {
  if (user.status && user.status !== 'active') return 'inactive';
  const role = String(user.role || '').toLowerCase();
  const isSystem = ['system_admin', 'system_support', 'super_admin'].includes(role) || user.persona === 'system';
  if (isSystem) return null;
  if (user.tenant_id) {
    const { rows } = await adminPool.query('SELECT status FROM sys_tenants WHERE id = $1', [user.tenant_id]);
    if (rows[0] && rows[0].status !== 'active') return 'tenant_suspended';
  }
  const isTenantLevel = ['tenant_owner', 'tenant_manager'].includes(role) || user.persona === 'tenant';
  if (!isTenantLevel && user.business_id) {
    const { rows } = await adminPool.query('SELECT status FROM sys_businesses WHERE id = $1', [user.business_id]);
    if (rows[0] && rows[0].status === 'archived') return 'business_archived';
  }
  return null;
}

/**
 * Refuse a sign-in for an account that may not be used: a deactivated user, a user of a
 * suspended tenant, or a user of an archived business. A deactivated user gets the same
 * answer as a wrong password (the account's existence is not confirmed); the other two get a
 * message that says what happened, because the person does have a valid account.
 */
async function assertAccountUsable(user: any): Promise<void> {
  const reason = await accountBlockReason(user);
  if (reason === 'inactive') throw new Error(msg('errors:auth.invalidCredentials'));
  if (reason === 'tenant_suspended') throw Object.assign(new Error(msg('errors:auth.thisOrganisationSAccountIsSuspended')), { code: 'TENANT_SUSPENDED' });
  if (reason === 'business_archived') throw Object.assign(new Error(msg('errors:auth.thisBusinessIsNoLongerActive')), { code: 'BUSINESS_ARCHIVED' });
}

export async function loginUser(
  tenantId: string,
  email: string,
  password: string,
  ip: string,
  userAgent: string,
): Promise<{ user: any; accessToken: string; refreshToken: string; requiresMfa: boolean }> {
  // Check lockout
  if (await isAccountLocked(email, tenantId)) {
    throw new Error(msg('errors:auth.accountIsLockedPleaseTryAgain'));
  }

  const user = await findUserByEmail(email, tenantId);
  if (!user) {
    // Fallback: try to find user by email across all tenants
    const { rows: fallbackRows } = await adminPool.query(
      "SELECT * FROM usr_users WHERE email = $1 AND status = 'active'",
      [email],
    );
    if (fallbackRows.length === 0) {
      await recordLoginAttempt(email, tenantId, ip, false);
      throw new Error(msg('errors:auth.invalidCredentials'));
    }
    // Use the found user and their actual tenant
    const foundUser = fallbackRows[0];
    const effectiveTenantId = foundUser.tenant_id;

    if (!foundUser.password_hash) {
      throw new Error(msg('errors:auth.invalidCredentials'));
    }

    const valid = await verifyPassword(password, foundUser.password_hash);
    if (!valid) {
      await recordLoginAttempt(email, effectiveTenantId, ip, false);
      throw new Error(msg('errors:auth.invalidCredentials'));
    }

    await assertAccountUsable(foundUser);
    await recordLoginAttempt(email, effectiveTenantId, ip, true);
    await clearLoginAttempts(email, effectiveTenantId);

    const { rows: mfaRows } = await adminPool.query(
      'SELECT * FROM usr_user_mfa WHERE user_id = $1 AND enabled = true',
      [foundUser.id],
    );
    if (mfaRows.length > 0) {
      return { user: foundUser, accessToken: '', refreshToken: '', requiresMfa: true };
    }

    const role = await getUserRole(foundUser.id, effectiveTenantId);
    const permissions = await getUserPermissions(foundUser.id, effectiveTenantId);
    const accessToken = generateAccessToken(foundUser.id, effectiveTenantId, role, permissions);
    const refreshToken = generateRefreshToken();
    await storeRefreshToken(foundUser.id, refreshToken, userAgent, ip);
    await recordLogin(foundUser.id).catch(() => undefined);

    return { user: foundUser, accessToken, refreshToken, requiresMfa: false };
  }

  if (!user.password_hash) {
    throw new Error(msg('errors:auth.invalidCredentials'));
  }

  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) {
    await recordLoginAttempt(email, tenantId, ip, false);
    throw new Error(msg('errors:auth.invalidCredentials'));
  }

  await assertAccountUsable(user);

  // Successful login
  await recordLoginAttempt(email, tenantId, ip, true);
  await clearLoginAttempts(email, tenantId);

  // Check MFA status
  const { rows: mfaRows } = await adminPool.query(
    'SELECT * FROM usr_user_mfa WHERE user_id = $1 AND enabled = true',
    [user.id],
  );

  if (mfaRows.length > 0) {
    // Return partial auth — MFA required
    const tempToken = jwt.sign({ sub: user.id, tid: tenantId, mfa: true }, getJwtSecret(), { expiresIn: '5m' });
    return { user, accessToken: '', refreshToken: '', requiresMfa: true };
  }

  // Generate full tokens
  const role = await getUserRole(user.id, tenantId);
  const permissions = await getUserPermissions(user.id, tenantId);
  const accessToken = generateAccessToken(user.id, tenantId, role, permissions);
  const refreshToken = generateRefreshToken();
  await storeRefreshToken(user.id, refreshToken, userAgent, ip);
  // Phase 46: the login date, shown on the person's profile. Never blocks a login.
  await recordLogin(user.id).catch(() => undefined);

  return { user, accessToken, refreshToken, requiresMfa: false };
}

// --- Token refresh ---

export async function refreshAccessToken(
  token: string,
): Promise<{ accessToken: string; refreshToken: string }> {
  const stored = await validateRefreshToken(token);
  if (!stored) {
    throw new Error(msg('errors:auth.invalidOrExpiredRefreshToken'));
  }

  const user = await findUserById(stored.user_id);
  if (!user || user.status !== 'active') {
    throw new Error(msg('errors:auth.userNotFoundOrInactive'));
  }
  if (await accountBlockReason(user)) {
    throw new Error(msg('errors:auth.userNotFoundOrInactive'));
  }

  // Revoke old, issue new (rotation)
  await revokeRefreshToken(token);

  const role = await getUserRole(user.id, user.tenant_id);
  const permissions = await getUserPermissions(user.id, user.tenant_id);
  const accessToken = generateAccessToken(user.id, user.tenant_id, role, permissions);
  const newRefreshToken = generateRefreshToken();
  await storeRefreshToken(user.id, newRefreshToken, '', '');

  return { accessToken, refreshToken: newRefreshToken };
}
