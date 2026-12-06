import { Router, Request, Response } from 'express';
import { success, error } from '../utils/response';
import { selfCheckInLimiter } from '../middleware/rate-limit';
import { CustomerEventError } from '../services/customer-events.service';
import * as offers from '../services/event-offers.service';
import { msg } from '../i18n';

/**
 * Accept a waiting-list offer from your own phone or computer (spec 51, gap 6, part 5b-2). No login:
 * the long personal code in the offer email's link identifies the one offer, and the link works only
 * while the place is held. The page takes the step the event's Reservation Payment Rule asks for.
 */
export const publicEventOffersRouter = Router();
publicEventOffersRouter.use(selfCheckInLimiter);

function refuse(res: Response, err: unknown, fallback: string): void {
  if (err instanceof CustomerEventError) { error(res, err.message, err.code, err.status); return; }
  const e = err as { code?: string; message?: string };
  if (e?.code === 'NO_CONNECTION') { error(res, e.message || fallback, 'NO_CONNECTION', 409); return; }
  console.error(fallback, e?.message || err);
  error(res, fallback, 'INTERNAL_ERROR', 500);
}

// GET /v1/public/event-offers/:code: the offer (also after it ended, so the page can say so)
publicEventOffersRouter.get('/:code', async (req: Request, res: Response) => {
  try {
    const view = await offers.offerView(req.params.code);
    if (!view) { error(res, msg('errors:eventOffers.linkNotValid'), 'NOT_FOUND', 404); return; }
    success(res, view);
  } catch (err) { refuse(res, err, 'The offer could not be loaded'); }
});

// POST /v1/public/event-offers/:code/card-session: a card capture (the rule takes a card)
publicEventOffersRouter.post('/:code/card-session', async (req: Request, res: Response) => {
  try { success(res, await offers.offerCardSession(req.params.code), undefined, 201); }
  catch (err) { refuse(res, err, 'The card form could not be started'); }
});

// POST /v1/public/event-offers/:code/accept: take the place (with the captured card when the rule takes one)
publicEventOffersRouter.post('/:code/accept', async (req: Request, res: Response) => {
  try {
    const capture = req.body?.card_capture && typeof req.body.card_capture === 'object' ? req.body.card_capture as Record<string, unknown> : null;
    const card = typeof req.body?.payment_method_id === 'string' && req.body.payment_method_id ? req.body.payment_method_id as string : null;
    success(res, await offers.acceptOffer(req.params.code, { capturePayload: capture, paymentMethodId: card }), undefined, 201);
  } catch (err) { refuse(res, err, 'The place could not be accepted'); }
});

// POST /v1/public/event-offers/:code/pay: finish the card payment (charged at reservation)
publicEventOffersRouter.post('/:code/pay', async (req: Request, res: Response) => {
  try { success(res, await offers.payOffer(req.params.code, String(req.body?.provider_reference || ''))); }
  catch (err) { refuse(res, err, 'The payment could not be finished'); }
});

// POST /v1/public/event-offers/:code/decline: "no thanks", the place goes to the next person
publicEventOffersRouter.post('/:code/decline', async (req: Request, res: Response) => {
  try { await offers.declineOffer(req.params.code); success(res, { declined: true }); }
  catch (err) { refuse(res, err, 'The offer could not be given back'); }
});
