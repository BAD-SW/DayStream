import { Router, Request, Response } from 'express';
import { authenticate, AuthenticatedRequest } from '../auth/middleware';
import { tenantContext } from '../auth/tenant-context';
import { requirePermission } from '../auth/permissions';
import { success, error } from '../utils/response';
import * as campaigns from '../services/campaigns.service';
import { CampaignError } from '../services/campaigns.service';
import { msg } from '../i18n';
import { interpretAudience, InterpretError } from '../services/campaign-interpret.service';
import { LlmError } from '../services/llm.service';
import { draftMessages, saveDrafts } from '../services/campaign-draft.service';
import { CampaignTemplateError } from '../services/campaign-templates.service';
import { scheduleCampaign, pauseCampaign, resumeCampaign, readiness, sendingEnabled, setSending } from '../services/campaign-schedule.service';
import { listRuns, runNow, campaignResults, resultPeople, unconnectedChannels } from '../services/campaign-runs.service';
import type { ResultKind } from '../services/campaign-runs.service';
import * as letters from '../services/campaign-letters.service';

/** Campaigns (Phase 43 part 4a; design 8): the list, a campaign's Who and How, and the audience preview. */
export const campaignsRouter = Router();
campaignsRouter.use(authenticate);
campaignsRouter.use(tenantContext);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function businessOf(req: Request, res: Response): string | null {
  const id = typeof req.query.business_id === 'string' ? req.query.business_id : (req.body?.business_id as string | undefined);
  if (!id || !UUID.test(id)) { error(res, msg('errors:campaigns.businessIdRequired'), 'VALIDATION_ERROR', 400); return null; }
  return id;
}
function idOf(value: string, res: Response): string | null {
  if (!UUID.test(value)) { error(res, msg('errors:campaigns.notFound'), 'NOT_FOUND', 404); return null; }
  return value;
}
function fail(res: Response, err: unknown, what: string) {
  if (err instanceof CampaignError) {
    error(res, err.message, err.code, err.status, err.details); return;
  }
  console.error(what, (err as Error)?.message || err);
  error(res, msg('errors:campaigns.failed'), 'INTERNAL_ERROR', 500);
}
const actor = (req: Request) => (req as AuthenticatedRequest).user.sub;

campaignsRouter.get('/', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { success(res, await campaigns.listCampaigns(businessId, req.query.status === 'archived')); } catch (err) { fail(res, err, 'List campaigns'); }
});

campaignsRouter.post('/', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { success(res, await campaigns.createCampaign(businessId, req.body?.name, actor(req)), undefined, 201); } catch (err) { fail(res, err, 'Create campaign'); }
});

/** The business's own names a criterion refers to (services, staff, tags...), for the pills. */
campaignsRouter.get('/audience/options', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { success(res, await campaigns.lookup(businessId, req.query.kind)); } catch (err) { fail(res, err, 'Audience options'); }
});

campaignsRouter.get('/audience/customers', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { success(res, await campaigns.searchCustomers(businessId, typeof req.query.q === 'string' ? req.query.q : '')); } catch (err) { fail(res, err, 'Search customers'); }
});

/** Campaign sending for the business in general (Settings > Processes): on by default. */
campaignsRouter.get('/sending', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  try { success(res, { enabled: await sendingEnabled(businessId) }); } catch (err) { fail(res, err, 'Campaign sending'); }
});
campaignsRouter.put('/sending', requirePermission('settings:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  if (typeof req.body?.enabled !== 'boolean') { error(res, msg('errors:campaigns.sendingInvalid'), 'VALIDATION_ERROR', 400); return; }
  try { success(res, { enabled: await setSending(businessId, req.body.enabled, actor(req)) }); } catch (err) { fail(res, err, 'Campaign sending'); }
});
campaignsRouter.get('/:id', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { success(res, await campaigns.getCampaign(businessId, id)); } catch (err) { fail(res, err, 'Get campaign'); }
});

campaignsRouter.put('/:id', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try {
    success(res, await campaigns.updateCampaign(businessId, id, {
      name: req.body?.name, criteria: req.body?.criteria, channels: req.body?.channels, default_channel: req.body?.default_channel,
      template_id: req.body?.template_id, about: req.body?.about, purpose: req.body?.purpose,
    }, actor(req)));
  } catch (err) { fail(res, err, 'Update campaign'); }
});

campaignsRouter.post('/:id/archive', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { success(res, await campaigns.setArchived(businessId, id, true, actor(req))); } catch (err) { fail(res, err, 'Archive campaign'); }
});

campaignsRouter.post('/:id/restore', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { success(res, await campaigns.setArchived(businessId, id, false, actor(req))); } catch (err) { fail(res, err, 'Restore campaign'); }
});

campaignsRouter.post('/:id/audience/preview', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try {
    success(res, await campaigns.previewAudience(businessId, id, {
      criteria: req.body?.criteria, channels: req.body?.channels, default_channel: req.body?.default_channel, list: req.body?.list, offset: req.body?.offset, purpose: req.body?.purpose,
    }));
  } catch (err) { fail(res, err, 'Preview audience'); }
});

/** The sentence and the exchange to criteria and questions, through the language model (design 2.1b). */
campaignsRouter.post('/:id/audience/interpret', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try {
    await campaigns.getCampaign(businessId, id);
    success(res, await interpretAudience(businessId, id, req.body?.sentence, req.body?.exchange, req.body?.language));
  } catch (err) {
    if (err instanceof LlmError || err instanceof InterpretError) { error(res, err.message, err.code, err.status); return; }
    fail(res, err, 'Interpret audience');
  }
});

/** Draft it for me (design 4.4): a subject and body per channel and language from the "about" line. */
campaignsRouter.post('/:id/draft', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { success(res, await draftMessages(businessId, id, { about: req.body?.about, change: req.body?.change, previous: req.body?.previous, language: req.body?.language, channels: req.body?.channels, purpose: req.body?.purpose })); }
  catch (err) {
    if (err instanceof LlmError) { error(res, err.message, err.code, err.status); return; }
    fail(res, err, 'Draft campaign messages');
  }
});

/** Save drafts as the versions of the campaign's template (created when the campaign has none). */
campaignsRouter.post('/:id/draft/save', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { success(res, await saveDrafts(businessId, id, req.body?.drafts, req.body?.replace === true, actor(req))); }
  catch (err) {
    if (err instanceof CampaignTemplateError) { error(res, err.message, err.code, err.status); return; }
    fail(res, err, 'Save campaign drafts');
  }
});

/** When (design 3): what is still needed before starting, schedule or start, pause, resume, and the runs. */
campaignsRouter.get('/:id/readiness', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { success(res, await readiness(businessId, await campaigns.getCampaign(businessId, id))); } catch (err) { fail(res, err, 'Campaign readiness'); }
});
/** The campaign's channels that cannot be sent yet (no connection for them); its customers on those are recorded as not sent. */
campaignsRouter.get('/:id/unconnected', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { success(res, await unconnectedChannels(businessId, (await campaigns.getCampaign(businessId, id)).channels)); } catch (err) { fail(res, err, 'Campaign connections'); }
});
campaignsRouter.post('/:id/schedule', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { success(res, await scheduleCampaign(businessId, id, req.body ?? {}, actor(req))); } catch (err) { fail(res, err, 'Schedule campaign'); }
});
campaignsRouter.post('/:id/pause', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { success(res, await pauseCampaign(businessId, id, actor(req))); } catch (err) { fail(res, err, 'Pause campaign'); }
});
campaignsRouter.post('/:id/resume', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { success(res, await resumeCampaign(businessId, id, actor(req))); } catch (err) { fail(res, err, 'Resume campaign'); }
});
/** Run now (to try a campaign): a run at once, outside its schedule (which stays as it was). */
campaignsRouter.post('/:id/run-now', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { success(res, await runNow(businessId, id)); } catch (err) { fail(res, err, 'Run campaign now'); }
});
/** Results (part 6): the campaign's totals, and who is behind each. */
const RESULT_KINDS: readonly ResultKind[] = ['matched', 'sent', 'delivered', 'failed', 'not_sent', 'unsubscribed', 'replies'];
campaignsRouter.get('/:id/results', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { await campaigns.getCampaign(businessId, id); success(res, await campaignResults(businessId, id)); } catch (err) { fail(res, err, 'Campaign results'); }
});
campaignsRouter.get('/:id/results/people', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  const kind = RESULT_KINDS.find((k) => k === req.query.kind);
  if (!kind) { error(res, msg('errors:campaigns.resultKindInvalid'), 'VALIDATION_ERROR', 400); return; }
  try { await campaigns.getCampaign(businessId, id); success(res, await resultPeople(businessId, id, kind, Number(req.query.offset) || 0, Number(req.query.limit) || 20)); }
  catch (err) { fail(res, err, 'Campaign result people'); }
});
campaignsRouter.get('/:id/runs', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  try { await campaigns.getCampaign(businessId, id); success(res, await listRuns(businessId, id, Number(req.query.offset) || 0, Number(req.query.limit) || 20)); }
  catch (err) { fail(res, err, 'Campaign runs'); }
});

// ── Letters of a send (part 7c; design 5.3) ─────────────────────────────────

const runOf = (req: Request, res: Response): string | null => idOf(req.params.runId, res);

/** The send's letters as one print-ready PDF; ?size=a4|letter (else the business's usual paper). */
campaignsRouter.get('/:id/runs/:runId/letters.pdf', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  const runId = runOf(req, res); if (!runId) return;
  const size = req.query.size === 'a4' || req.query.size === 'letter' ? req.query.size : undefined;
  try {
    const out = await letters.lettersPdf(businessId, id, runId, size);
    if (!out) { error(res, msg('errors:campaigns.noLetters'), 'NOT_FOUND', 404); return; }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="letters-${runId.slice(0, 8)}-${out.size}.pdf"`);
    res.send(out.pdf);
  } catch (err) { fail(res, err, 'Campaign letters'); }
});

/** The send's list of letters (name, address, language) as CSV. */
campaignsRouter.get('/:id/runs/:runId/letters.csv', requirePermission('campaigns:read'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  const runId = runOf(req, res); if (!runId) return;
  try {
    const csv = await letters.lettersCsv(businessId, id, runId, {
      name: msg('errors:campaigns.lettersColName'), line1: msg('errors:campaigns.lettersColAddress'), line2: msg('errors:campaigns.lettersColPlace'), language: msg('errors:campaigns.lettersColLanguage'),
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="letters-${runId.slice(0, 8)}.csv"`);
    res.send(csv);
  } catch (err) { fail(res, err, 'Campaign letters list'); }
});

/** Mark the send's letters as posted ({ posted: true }), or not. */
campaignsRouter.post('/:id/runs/:runId/posted', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  const runId = runOf(req, res); if (!runId) return;
  try { success(res, await letters.markPosted(businessId, id, runId, req.body?.posted !== false, actor(req))); }
  catch (err) { fail(res, err, 'Mark letters posted'); }
});

/** Add a customer by hand (`included`), remove one (`excluded`), or put them back to the criteria (`null`). */
campaignsRouter.put('/:id/members/:customerId', requirePermission('campaigns:*'), async (req: Request, res: Response) => {
  const businessId = businessOf(req, res); if (!businessId) return;
  const id = idOf(req.params.id, res); if (!id) return;
  const customerId = idOf(req.params.customerId, res); if (!customerId) return;
  const kind = req.body?.kind === 'included' || req.body?.kind === 'excluded' ? req.body.kind : req.body?.kind === null ? null : undefined;
  if (kind === undefined) { error(res, msg('errors:campaigns.memberKindInvalid'), 'VALIDATION_ERROR', 400); return; }
  try { success(res, await campaigns.setMember(businessId, id, customerId, kind, actor(req))); } catch (err) { fail(res, err, 'Campaign member'); }
});
