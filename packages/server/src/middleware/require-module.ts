import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import type { JwtPayload } from '../auth/middleware';
import { callerScope } from '../auth/tenant-context';
import { isModuleInUse, listModules, moduleChecksOn } from '../services/modules.service';
export { setModuleChecks } from '../services/modules.service';
import { msg } from '../i18n';

/**
 * Refusing new use of a module that is off for a business (spec 51, gap 20; criteria 10 and 11; design 20.4).
 * Only changes are refused (POST, PUT, PATCH, DELETE): what is already in force keeps working, so reading it stays
 * open (the screens hide it) and so do the few changes that wind down or use what is in force.
 */
interface ModuleRoute {
  prefix: string;
  /** The module; or worked out from the request (a Checkout line's type). */
  key: string | ((req: Request) => string | null);
  /** Changes still allowed: they wind down or use what is in force. */
  allow?: RegExp[];
  /** When given, only these changes are checked (the rest of the router belongs to no module). */
  only?: RegExp[];
}

/** A line sold at Checkout: products, memberships and packages are new use of their modules. */
const CHECKOUT_LINE_MODULE: Record<string, string> = { product: 'module.products', membership: 'module.memberships', package: 'module.packages' };

export const MODULE_ROUTES: ModuleRoute[] = [
  { prefix: '/v1/inbox', key: 'module.inbox' },
  { prefix: '/v1/schedule', key: 'module.schedule' },
  { prefix: '/v1/ap', key: 'module.accounting' },
  { prefix: '/v1/payroll', key: 'module.accounting' },
  // Unsubscribing and the providers' delivery reports keep working for what was already sent.
  { prefix: '/v1/marketing', key: 'module.marketing', allow: [/^\/unsubscribe$/, /^\/webhooks\//, /^\/funnels\/[^/]+\/submit$/] },
  // A website already live keeps taking its forms.
  { prefix: '/v1/cms', key: 'module.website', allow: [/^\/forms\/submit$/] },
  { prefix: '/v1/clock', key: 'module.time_clock' },
  { prefix: '/v1/community', key: 'module.community' },
  // Tax categories are shared by products and events.
  { prefix: '/v1/services', key: 'module.services', allow: [/^\/tax-categories(\/|$)/] },
  { prefix: '/v1/merchandise', key: 'module.products' },
  { prefix: '/v1/inventory', key: 'module.products' },
  // Goods already ordered can still be received, billed and closed.
  { prefix: '/v1/purchase-orders', key: 'module.products', allow: [/^\/[^/]+\/(receive|bill|close)$/] },
  // Memberships already sold: cancelled, paused, resumed, their card changed.
  { prefix: '/v1/memberships', key: 'module.memberships', allow: [/^\/[^/]+\/(cancel|pause|resume|payment-method)$/] },
  // Packages already sold: their sessions used.
  { prefix: '/v1/packages', key: 'module.packages', allow: [/^\/purchases\/[^/]+\/redeem$/] },
  { prefix: '/v1/promotions', key: 'module.promotions' },
  // A new appointment needs Services; what is already booked (check-in, cancel, reschedule) carries on.
  { prefix: '/v1/bookings', key: 'module.services', only: [/^\/?$/] },
  // Selling at Checkout: a product, a membership or a package line.
  { prefix: '/v1/checkout', only: [/^\/orders\/[^/]+\/items$/],
    key: (req) => CHECKOUT_LINE_MODULE[String((req.body as Record<string, unknown> | undefined)?.item_type ?? (req.body as Record<string, unknown> | undefined)?.itemType ?? '')] ?? null },
  // The booking widget: booking a service, buying a package or a membership.
  { prefix: '/v1/widget', key: 'module.services', only: [/^\/(availability\/hold|booking)$/] },
  { prefix: '/v1/widget', key: 'module.packages', only: [/^\/package-purchase$/] },
  { prefix: '/v1/widget', key: 'module.memberships', only: [/^\/membership-enrollment$/] },
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);


/** The business a request acts for: the one it names, else the signed-in user's own. */
async function businessOfRequest(req: Request): Promise<string | null> {
  const named = [req.headers['x-business-id'], req.query.business_id, req.query.businessId,
    req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>).business_id : undefined]
    .find((v): v is string => typeof v === 'string' && UUID.test(v));
  if (named) return named;
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ') || !process.env.JWT_SECRET) return null;
  try {
    const decoded = jwt.verify(auth.substring(7), process.env.JWT_SECRET) as JwtPayload;
    return (await callerScope(decoded.sub))?.businessId ?? null;
  } catch {
    return null; // the router's own authentication answers
  }
}

/** One middleware for the API: finds the module of the address, and refuses a change when it is off for the business. */
export function requireModules() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!moduleChecksOn() || READS.has(req.method)) { next(); return; }
    const path = req.path;
    const route = MODULE_ROUTES.find((r) => {
      if (path !== r.prefix && !path.startsWith(`${r.prefix}/`)) return false;
      const rest = path.slice(r.prefix.length) || '/';
      return !r.only || r.only.some((re) => re.test(rest));
    });
    if (!route) { next(); return; }
    const rest = path.slice(route.prefix.length) || '/';
    if (route.allow?.some((re) => re.test(rest))) { next(); return; }
    const key = typeof route.key === 'function' ? route.key(req) : route.key;
    if (!key) { next(); return; }
    (async () => {
      const businessId = await businessOfRequest(req);
      // Tenant and platform screens act for no single business.
      if (!businessId || (await isModuleInUse(businessId, key))) { next(); return; }
      const label = (await listModules()).find((m) => m.key === key)?.label ?? key;
      res.status(403).json({ error: msg('errors:modules.moduleOff', { module: label }), code: 'MODULE_OFF', module: key });
    })().catch(next);
  };
}
