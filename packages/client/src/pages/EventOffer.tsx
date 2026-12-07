import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '../design-system/components/actions/Button';
import { PublicLanguageBar } from '../components/PublicLanguageBar';
import { StripeCardCapture } from '../components/StripeCardCapture';
import { StripeOneTimeCardCharge } from '../components/StripeOneTimeCardCharge';
import * as offersApi from '../api/eventOffers';
import type { EventOffer as Offer, OfferPayment } from '../api/eventOffers';
import { errorText } from '../components/events/eventHelpers';
import { formatCurrency } from '../utils/currency';
import { formatDateTime, formatTime } from '../utils/format';
import './EventOffer.css';

/**
 * Accept a waiting-list offer (spec 51, gap 6, part 5b-2). Reached from the link in the offer email; no
 * login, the personal code in the link identifies the one offer. The page takes the step the event's
 * Reservation Payment Rule asks for: accept (pay at reception), accept with a card (taken, not charged),
 * pay and accept, or accept with nothing to pay. "No thanks" gives the place to the next person.
 */
export function EventOffer() {
  const { code = '' } = useParams<{ code: string }>();
  const { t } = useTranslation('portal');
  const [offer, setOffer] = useState<Offer | null>(null);
  const [invalid, setInvalid] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cardForm, setCardForm] = useState<{ clientSecret: string; publishableKey: string } | null>(null);
  const [payment, setPayment] = useState<OfferPayment | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // The rule takes a card: one of their saved cards ('' = add a new card), the one chosen for them first.
  const [cardId, setCardId] = useState('');

  const load = useCallback(async () => {
    try {
      const o = await offersApi.getOffer(code);
      setOffer(o);
      setCardId((cur) => (cur && o.saved_cards.some((c) => c.id === cur) ? cur : o.saved_cards.find((c) => c.preferred)?.id || ''));
    }
    catch (err: unknown) { setInvalid(errorText(err, t('offer.invalid'))); }
  }, [code, t]);
  useEffect(() => { void load(); }, [load]);

  if (invalid) return <Screen><p role="alert" className="eof-text">{invalid}</p></Screen>;
  if (!offer) return <Screen><p role="status" className="eof-text">{t('common:loading')}</p></Screen>;

  const ev = offer.event;
  const when = `${formatDateTime(ev.start_time, ev.timezone)}–${formatTime(ev.end_time, ev.timezone)}`;
  const toPay = offer.total > 0;
  const rule = toPay ? offer.payment_rule : 'no_card';
  const money = (c: number) => formatCurrency(c, ev.currency);

  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await action(); }
    catch (err: unknown) { setError(errorText(err, t('offer.failed'))); await load(); }
    finally { setBusy(false); }
  };
  const accept = (cardCapture?: Record<string, unknown>) => run(async () => {
    let card: { paymentMethodId?: string; capture?: Record<string, unknown> } | undefined;
    if (rule === 'card_required') {
      if (cardCapture) card = { capture: cardCapture };
      else if (cardId) card = { paymentMethodId: cardId };
      else {
        // A new card: the card form, then accepting with the card just captured.
        const session = await offersApi.offerCardSession(code);
        if (session.clientSecret && session.publishableKey) { setCardForm({ clientSecret: session.clientSecret, publishableKey: session.publishableKey }); return; }
        card = { capture: {} }; // the test processor: no card form
      }
    }
    setCardForm(null);
    const out = await offersApi.acceptOffer(code, card);
    if (out.payment) { setPayment(out.payment); return; }
    setDone(out.registration.status === 'confirmed'
      ? t('offer.doneConfirmed', { title: ev.title, reference: out.registration.reference_number })
      : t('offer.doneReception', { title: ev.title, amount: money(offer.total), reference: out.registration.reference_number }));
  });
  const pay = (providerReference: string) => run(async () => {
    const reg = await offersApi.payOffer(code, providerReference);
    setPayment(null);
    setDone(t('offer.donePaid', { title: ev.title, amount: money(offer.total), reference: reg.reference_number }));
  });
  const decline = () => run(async () => { await offersApi.declineOffer(code); setDone(t('offer.declined')); });

  return (
    <Screen>
      <h1 className="eof-title">{offer.first_name ? t('offer.titleName', { name: offer.first_name }) : t('offer.title')}</h1>
      <p className="eof-text"><strong>{ev.title}</strong><br />{when}{ev.location_name ? <><br />{ev.location_name}</> : null}<br />{ev.business_name}</p>
      {done ? <p role="status" className="eof-ok">{done}</p>
        : offer.status === 'taken' ? <p role="status" className="eof-ok">{t('offer.taken')}</p>
        : offer.status === 'ended' ? <p role="status" className="eof-text">{t('offer.ended')}</p>
        : (
          <>
            {offer.held_until && <p className="eof-held">{t('offer.heldUntil', { count: offer.group_size, until: formatDateTime(offer.held_until, ev.timezone) })}</p>}
            <dl className="eof-sum">
              <dt>{t('offer.people')}</dt><dd>{offer.group_size}</dd>
              {offer.fee_cents > 0 && <><dt>{t('offer.fee')}</dt><dd>{t('offer.feePerPerson', { amount: money(offer.fee_cents) })}</dd></>}
              {offer.member_admitted && <><dt>{t('offer.membership')}</dt><dd>{t('offer.memberAdmitted')}</dd></>}
              {offer.tax > 0 && <><dt>{t('offer.tax')}</dt><dd>{money(offer.tax)}</dd></>}
              <dt className="eof-total">{t('offer.total')}</dt><dd className="eof-total">{toPay ? money(offer.total) : t('offer.nothingToPay')}</dd>
            </dl>
            {toPay && <p className="eof-note">{t(`offer.ruleNote.${rule}`)}</p>}
            {error && <p role="alert" className="eof-error">{error}</p>}
            {payment ? (
              payment.client_secret && payment.publishable_key
                ? <StripeOneTimeCardCharge clientSecret={payment.client_secret} publishableKey={payment.publishable_key} busyLabel={t('offer.paying')}
                    onPaid={(pi) => { void pay(pi); }} onCancel={() => { setPayment(null); void load(); }} />
                // The test processor (no card form): the payment succeeds when confirmed.
                : <Button onClick={() => { void pay(payment.provider_reference); }} loading={busy} style={{ width: '100%' }}>{t('offer.payTest', { amount: money(payment.amount) })}</Button>
            ) : (
              <div className="eof-actions">
                {rule === 'card_required' && !cardForm && offer.saved_cards.length > 0 && (
                  <fieldset className="eof-cards">
                    <legend className="eof-legend">{t('offer.cardToHold')}</legend>
                    {offer.saved_cards.map((c) => (
                      <label key={c.id} className="eof-card-choice">
                        <input type="radio" name="eof-card" checked={cardId === c.id} onChange={() => setCardId(c.id)} />
                        <span>{[c.brand || t('offer.card'), c.last4 ? `\u2022\u2022\u2022\u2022 ${c.last4}` : ''].filter(Boolean).join(' ')}</span>
                      </label>
                    ))}
                    <label className="eof-card-choice">
                      <input type="radio" name="eof-card" checked={cardId === ''} onChange={() => setCardId('')} />
                      <span>{t('offer.newCard')}</span>
                    </label>
                  </fieldset>
                )}
                {cardForm ? (
                  <StripeCardCapture clientSecret={cardForm.clientSecret} publishableKey={cardForm.publishableKey}
                    onCaptured={(paymentMethodId) => { void accept({ paymentMethodId }); }} onCancel={() => setCardForm(null)} />
                ) : (
                  <Button onClick={() => { void accept(); }} loading={busy} style={{ width: '100%' }}>
                    {rule === 'charge_at_booking' ? t('offer.payAndAccept', { amount: money(offer.total) })
                      : rule === 'card_required' ? (cardId ? t('offer.acceptWithSavedCard') : t('offer.acceptWithCard'))
                      : t('offer.accept')}
                  </Button>
                )}
                {/* Always there, as a clear button: the place goes to the next person. */}
                <Button variant="secondary" onClick={() => { void decline(); }} disabled={busy} style={{ width: '100%' }}>{t('offer.decline')}</Button>
              </div>
            )}
          </>
        )}
    </Screen>
  );
}

function Screen({ children }: { children: React.ReactNode }) {
  return (
    <div className="eof-page">
      <PublicLanguageBar />
      <main className="eof-card">{children}</main>
    </div>
  );
}
