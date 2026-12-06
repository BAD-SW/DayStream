import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation, Trans } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Button } from '../design-system/components/actions/Button';
import { Badge } from '../design-system/components/data/Badge';
import { ListEmpty } from '../design-system/components/data/ListRow';
import { Alert } from '../design-system/components/feedback/Alert';
import { ConfirmDialog } from '../design-system/components/feedback/ConfirmDialog';
import { StripeOneTimeCardCharge } from '../components/StripeOneTimeCardCharge';
import { StripeCardCapture } from '../components/StripeCardCapture';
import { formatCurrency } from '../utils/currency';
import { formatNumber } from '../utils/format';
import { useContextManager } from '../context/ContextManager';
import * as eventsApi from '../api/events';
import { apiClient } from '../api/client';
import type { CustomerEventDetail as Detail, CustomerRegistration, OnlinePayment } from '../api/events';
import { eventDateParts, refundWording } from './CustomerEvents';
import { errorText } from '../components/events/eventHelpers';
import './CustomerEvents.css';

function hoursWording(h: number, t: TFunction) {
  return h % 24 === 0 && h >= 24 ? t('eventDetail.days', { count: h / 24 }) : t('eventDetail.hours', { count: h });
}

export function CustomerEventDetail() {
  const { t } = useTranslation('portal');
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const businessId = useContextManager().activeContext.businessId;
  const [ev, setEv] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [people, setPeople] = useState(1);
  // The rule takes a card: the card form, then registering with the card just captured.
  const [cardForm, setCardForm] = useState<{ customerId: string; clientSecret: string; publishableKey: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [payment, setPayment] = useState<{ registrationId: string; session: OnlinePayment } | null>(null);
  const [done, setDone] = useState<{ title: string; text: string } | null>(null);
  const [toCancel, setToCancel] = useState<CustomerRegistration | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const data = await eventsApi.getCustomerEvent(id);
      setEv(data);
    } catch (e: unknown) { setError(errorText(e, t('eventDetail.loadFailed'))); }
    finally { setLoading(false); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (loading && !ev) return <ListEmpty>{t('common:loading')}</ListEmpty>;
  if (!ev) return <><button className="cev-back" onClick={() => navigate('/events')}>{t('eventDetail.backToEvents')}</button>{error && <Alert variant="error">{error}</Alert>}</>;

  const tz = ev.timezone;
  const s = eventDateParts(ev.start_time, tz);
  const e = eventDateParts(ev.end_time, tz);
  // The registration fee for each person (design 6.9); a member whose plan includes event admission does not pay for themselves.
  const fee = !ev.is_free && ev.fee_cents ? ev.fee_cents : 0;
  const charged = Math.max(people - (ev.member_admission ? 1 : 0), 0);
  const subtotal = fee * charged;
  const paid = subtotal > 0;
  const tax = paid ? Math.round(subtotal * ev.tax_rate / 10000) : 0;
  const active = ev.my_registrations.filter((r) => r.status === 'confirmed' || r.status === 'pending');
  const waiting = ev.my_waitlist[0];
  // A place offered from the waiting list is held for them (stage 5b): registering takes it, for up to the people it is for.
  const offer = waiting && waiting.status === 'notified' && active.length === 0 ? waiting : null;
  const full = !offer && ev.places_left !== null && ev.places_left <= 0;
  const maxPeople = offer ? Math.max(1, offer.group_size) : Math.max(1, Math.min(10, full || ev.places_left === null ? 10 : ev.places_left));

  // My own customer record for registering: the API resolves the person's record at the
  // hosting business; the one sent is the person's record at their own business.
  // The event's Reservation Payment Rule decides how the fee is paid (part 5b-2): charged now online,
  // a card held for the place (not charged), or paid at reception. A full event takes no card.
  const rule = paid ? ev.payment_rule : 'no_card';
  const register = async (cardCapture?: Record<string, unknown>) => {
    if (!ev.can_register) return;
    setBusy(true); setError('');
    try {
      const me = await apiClient.get('/v1/profile/customer');
      const customerId = me.data.data?.id;
      if (rule === 'card_required' && !full && !cardCapture) {
        const session = await eventsApi.beginEventCardSession(ev.id, customerId);
        if (session.clientSecret && session.publishableKey) { setCardForm({ customerId, clientSecret: session.clientSecret, publishableKey: session.publishableKey }); return; }
        cardCapture = {}; // the test processor: no card form
      }
      setCardForm(null);
      const out = await eventsApi.registerForEvent(ev.id, {
        customer_id: customerId, group_size: people, ...(cardCapture ? { card_capture: cardCapture } : {}),
      });
      if (out.waitlisted) {
        setDone({ title: t('eventDetail.waitlistTitle'), text: t('eventDetail.waitlistText', { title: ev.title, position: out.position }) });
      } else if (out.payment) {
        setPayment({ registrationId: out.id, session: out.payment });
      } else if (out.status === 'pending') {
        setDone({ title: t('eventDetail.reservedTitle'), text: t('eventDetail.reservedText', { title: ev.title, date: s.date, time: s.time, amount: formatCurrency(subtotal + tax, ev.currency) }) });
      } else {
        setDone({ title: t('eventDetail.registeredTitle'), text: t('eventDetail.registeredText', { title: ev.title, date: s.date, time: s.time }) });
      }
      await load();
    } catch (err: unknown) { setError(errorText(err, t('eventDetail.registerFailed'))); }
    finally { setBusy(false); }
  };

  const finishPayment = async (providerReference: string) => {
    if (!payment) return;
    setBusy(true); setError('');
    try {
      await eventsApi.payRegistration(payment.registrationId, providerReference);
      setPayment(null);
      setDone({ title: t('eventDetail.registeredTitle'), text: t('eventDetail.paidText', { title: ev.title, date: s.date, time: s.time, amount: formatCurrency(payment.session.amount, ev.currency) }) });
      await load();
    } catch (err: unknown) { setError(errorText(err, t('eventDetail.payFailed'))); await load(); }
    finally { setBusy(false); }
  };

  const cancelReg = async (r: CustomerRegistration) => {
    setError('');
    try {
      const out = await eventsApi.cancelMyRegistration(r.id);
      setDone({
        title: t('eventDetail.cancelledTitle'),
        text: out.refund
          ? t(out.refund.to === 'credit' ? 'eventDetail.cancelledCredit' : 'eventDetail.cancelledCard', { amount: formatCurrency(out.refund.amount, ev.currency) })
          : t('eventDetail.released', { title: ev.title }),
      });
      await load();
    } catch (err: unknown) { setError(errorText(err, t('eventDetail.cancelFailed'))); }
  };

  const policy = ev.cancellation.allowed && ev.cancellation.hours_before !== null
    ? t('eventDetail.policy', { time: hoursWording(ev.cancellation.hours_before, t), where: refundWording(ev.cancellation.refund_to) })
    : t('eventDetail.policyNone');

  return (
    <div>
      <button className="cev-back" onClick={() => navigate('/events')}>{t('eventDetail.backToEvents')}</button>
      {error && <Alert variant="error">{error}</Alert>}
      <div className="cev-detail">
        <div className="cev-panel">
          {ev.category_name && <span className="cev-type">{ev.category_name}</span>}
          <h1 className="cev-title" style={{ fontSize: 'var(--page-title-size)' }}>{ev.title}</h1>
          <dl className="cev-facts">
            <dt>{t('eventDetail.date')}</dt><dd>{s.date}</dd>
            <dt>{t('eventDetail.time')}</dt><dd>{s.time}–{e.time}</dd>
            {ev.location_name && <><dt>{t('eventDetail.location')}</dt><dd>{ev.location_name}{ev.place_address ? <><br />{ev.place_address}</> : null}</dd></>}
            {ev.host_business_name && businessId !== ev.host_business_id && <><dt>{t('eventDetail.hostedBy')}</dt><dd>{ev.host_business_name}</dd></>}
          </dl>
          <h2 className="cev-h">{t('eventDetail.about')}</h2>
          <p className="cev-p">{ev.description || t('eventDetail.noDescription')}</p>
          <h2 className="cev-h">{t('eventDetail.policyHeading')}</h2>
          <p className="cev-p">{policy}</p>
        </div>

        <div className="cev-panel">
          {done ? (
            <>
              <h2 className="cev-h" style={{ marginTop: 0 }}>{done.title}</h2>
              <p className="cev-p">{done.text}</p>
              <div className="cev-row" style={{ justifyContent: 'flex-start', marginTop: 'var(--space-md)' }}>
                <Button size="sm" onClick={() => navigate('/events?tab=mine')}>{t('eventDetail.seeMine')}</Button>
                <Button size="sm" variant="ghost" onClick={() => setDone(null)}>{t('eventDetail.backToEvent')}</Button>
              </div>
            </>
          ) : payment ? (
            <>
              <h2 className="cev-h" style={{ marginTop: 0 }}>{t('eventDetail.pay', { amount: formatCurrency(payment.session.amount, ev.currency) })}</h2>
              <p className="cev-small">{t('eventDetail.held')}</p>
              {payment.session.client_secret && payment.session.publishable_key ? (
                <StripeOneTimeCardCharge
                  clientSecret={payment.session.client_secret}
                  publishableKey={payment.session.publishable_key}
                  busyLabel={t('eventDetail.paying')}
                  onPaid={(pi) => finishPayment(pi)}
                  onCancel={() => { setPayment(null); load(); }}
                />
              ) : (
                // Test processor (no card form): the payment succeeds when confirmed.
                <div className="cev-row" style={{ justifyContent: 'flex-start' }}>
                  <Button onClick={() => finishPayment(payment.session.provider_reference)} loading={busy}>{t('eventDetail.payTest')}</Button>
                  <Button variant="ghost" onClick={() => { setPayment(null); load(); }}>{t('common:cancel')}</Button>
                </div>
              )}
            </>
          ) : active.length > 0 || (waiting && !offer) ? (
            <>
              <h2 className="cev-h" style={{ marginTop: 0 }}>{t('eventDetail.yourRegistration')}</h2>
              {active.map((r) => (
                <div key={r.id} className="cev-reg">
                  <div className="cev-row">
                    <span>{r.group_size > 1 ? t('eventDetail.peopleCount', { count: r.group_size }) : t('eventDetail.justMe')}{r.member_admitted ? ` · ${t('eventDetail.memberAdmitted')}` : ''}</span>
                    <Badge variant={r.status === 'confirmed' ? 'success' : 'warning'}>
                      {r.status === 'confirmed' ? t('events.registered') : r.awaiting_payment === 'online' ? t('events.my.paymentNotFinished') : t('events.my.payAtReception')}
                    </Badge>
                  </div>
                  <div className="cev-row"><span>{t('eventDetail.reference')}</span><span>{r.reference_number}</span></div>
                  {r.amount > 0 && <div className="cev-row"><span>{r.paid ? t('eventDetail.paid') : t('eventDetail.toPay')}</span><span>{formatCurrency(r.amount, ev.currency)}</span></div>}
                  {r.can_cancel && <Button size="sm" variant="secondary" onClick={() => setToCancel(r)}>{t('eventDetail.cancelRegistration')}</Button>}
                  {!r.can_cancel && r.cancel_blocked_reason && <p className="cev-small">{r.cancel_blocked_reason}</p>}
                  {r.can_cancel && r.cancel_until && (r.changed_event
                    ? <p className="cev-small"><Trans t={t} i18nKey="eventDetail.changed" values={{ date: eventDateParts(r.cancel_until, tz).date, time: eventDateParts(r.cancel_until, tz).time }} components={[<b />]} /></p>
                    : <p className="cev-small">{t('eventDetail.cancelUntil', { date: eventDateParts(r.cancel_until, tz).date, time: eventDateParts(r.cancel_until, tz).time })}</p>)}
                </div>
              ))}
              {waiting && (
                <div className="cev-reg">
                  <div className="cev-row"><span>{t('eventDetail.waitlist')}</span><Badge variant="info">{waiting.status === 'notified' ? t('events.my.placeOffered') : t('eventDetail.number', { position: waiting.position })}</Badge></div>
                  <Button size="sm" variant="secondary" onClick={async () => { await eventsApi.leaveWaitlist(waiting.id); await load(); }}>{t('events.leaveWaitlist')}</Button>
                </div>
              )}
            </>
          ) : !ev.open_for_registration ? (
            <p className="cev-p">{t('eventDetail.closed')}</p>
          ) : (
            <>
              <div className="cev-row" style={{ marginTop: 0 }}>
                <h2 className="cev-h" style={{ margin: 0 }}>{t('eventDetail.register')}</h2>
                <span className={full || (ev.places_left !== null && ev.places_left <= 5) ? 'cev-spots cev-spots--low' : 'cev-spots'}>{full ? t('events.fullWaitlist') : ev.places_left === null ? t('events:customer.noLimit') : t('events.spotsLeft', { count: ev.places_left })}</span>
              </div>
              {offer && offer.expires_at && <Alert variant="info">{t('eventDetail.offerHeld', { count: offer.group_size, date: eventDateParts(offer.expires_at, tz).date, time: eventDateParts(offer.expires_at, tz).time })}</Alert>}
              {fee > 0 && <div className="cev-row"><span>{t('eventDetail.fee')}</span><span>{t('eventDetail.feePerPerson', { amount: formatCurrency(fee, ev.currency) })}</span></div>}
              {fee > 0 && ev.member_admission && <p className="cev-small">{t('eventDetail.memberAdmission')}</p>}
              {!ev.can_register && ev.cannot_register_reason && <Alert variant="info">{ev.cannot_register_reason}</Alert>}
              <label className="cev-label" htmlFor="cev-people">{t('eventDetail.people')}</label>
              <select id="cev-people" className="cev-select" style={{ width: '100%' }} value={people} onChange={(x) => setPeople(Number(x.target.value))}>
                {Array.from({ length: maxPeople }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n === 1 ? t('eventDetail.justMe') : n}</option>)}
              </select>
              {paid && (
                <>
                  <div className="cev-row"><span>{charged > 1 ? t('eventDetail.feeTimes', { amount: formatCurrency(fee, ev.currency), count: charged }) : t('eventDetail.fee')}</span><span>{formatCurrency(subtotal, ev.currency)}</span></div>
                  {tax > 0 && <div className="cev-row"><span>{t('eventDetail.tax', { rate: formatNumber(ev.tax_rate / 100, { maximumFractionDigits: 2 }) })}</span><span>{formatCurrency(tax, ev.currency)}</span></div>}
                </>
              )}
              <div className="cev-row cev-total"><span>{t('eventDetail.total')}</span><span>{paid ? formatCurrency(subtotal + tax, ev.currency) : t('events.free')}</span></div>
              {paid && !full && rule !== 'no_card' && <p className="cev-small">{t(`eventDetail.ruleNote.${rule}`)}</p>}
              {cardForm ? (
                <StripeCardCapture clientSecret={cardForm.clientSecret} publishableKey={cardForm.publishableKey}
                  onCaptured={(paymentMethodId) => { void register({ paymentMethodId }); }} onCancel={() => setCardForm(null)} />
              ) : (
                <Button onClick={() => { void register(); }} loading={busy} disabled={!ev.can_register} style={{ width: '100%' }}>
                  {full ? t('events.joinWaitlist') : rule === 'charge_at_booking' ? t('eventDetail.continueToPayment') : rule === 'card_required' ? t('eventDetail.addCardAndRegister') : t('eventDetail.register')}
                </Button>
              )}
              {offer
                ? <Button variant="ghost" size="sm" onClick={async () => { await eventsApi.leaveWaitlist(offer.id); await load(); }} style={{ width: '100%' }}>{t('eventDetail.declineOffer')}</Button>
                : <p className="cev-small">{t('eventDetail.fullNote')}</p>}
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={!!toCancel}
        onClose={() => setToCancel(null)}
        onConfirm={() => { if (toCancel) cancelReg(toCancel); }}
        title={t('events.cancel.title')}
        message={[toCancel?.paid ? t('eventDetail.cancelMessagePaid', { title: ev.title, date: s.date, where: refundWording(toCancel?.refund_to) }) : t('eventDetail.cancelMessage', { title: ev.title, date: s.date }),
          // Within the event's late-cancel window (part 5c): the fee is kept from the refund, or charged.
          toCancel?.late_cancel_fee ? t(toCancel.paid ? 'eventDetail.lateFeeKept' : 'eventDetail.lateFeeCharged', { amount: formatCurrency(toCancel.late_cancel_fee, ev.currency) }) : ''].filter(Boolean).join(' ')}
        confirmLabel={t('events.cancel.confirm')}
        cancelLabel={t('events.cancel.keep')}
      />
    </div>
  );
}
