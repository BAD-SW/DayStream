import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { showMessage } from '../../design-system/components/feedback/dialogs';
import { Badge } from '../../design-system/components/data/Badge';
import * as eventsApi from '../../api/events';
import type { Event, Registration, WaitlistEntry } from '../../api/events';
import type { Customer } from '../../api/customers';
import { formatCurrency } from '../../utils/currency';
import { formatDateTime } from '../../utils/format';
import { CustomerSearch, customerName } from './CustomerSearch';
import { errorText } from './eventHelpers';
import { listPaymentMethods } from '../../api/payments';
import type { PaymentMethod } from '../../api/payments';
import { AddPaymentMethodInline } from '../AddPaymentMethodInline';
import { NoShowModal } from '../booking/NoShowFee';
import { ActionBtn, isLateStart } from '../booking/ActionBtn';

/** People a registration pays for: all of them, less the member admitted by their membership (design 6.9). */
const chargedPeople = (r: Registration) => Math.max(r.group_size - (r.member_enrollment_id ? 1 : 0), 0);

const regName = (r: Registration) => `${r.first_name || ''} ${r.last_name || ''}`.trim() || r.email || '';

/**
 * Who's coming (design 6.6): the registrations with their status, paid or not and check-in, registering a
 * customer; the Bookings list's buttons for an appointment, with the same text and logic (Check-in, which opens
 * Checkout when the fee is unpaid; Cancel; No-show, red when late, with the same No-show window); transferring and exporting; for an event
 * without registration a headcount and "Add a person"; and the waiting list.
 */
export function EventPeople({ event, businessId, timezone, canAct, onChanged }: {
  event: Event; businessId: string; timezone: string; canAct: boolean; onChanged: () => void;
}) {
  const { t } = useTranslation('events');
  const navigate = useNavigate();
  const [regs, setRegs] = useState<Registration[]>([]);
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [adding, setAdding] = useState(false);
  // The Bookings list's No-show window, for one registration (as for an appointment).
  const [pendingNoShow, setPendingNoShow] = useState<Registration | null>(null);
  const [reference, setReference] = useState('');
  const [headcount, setHeadcount] = useState(event.headcount === null ? '' : String(event.headcount));
  const door = !event.registration_required;

  const load = useCallback(async () => {
    try {
      const [r, w] = await Promise.all([eventsApi.getRegistrations(event.id, { limit: 500 }), eventsApi.getWaitlist(event.id)]);
      setRegs(r.data); setWaitlist(w);
    } catch (err: unknown) { setMessage({ ok: false, text: errorText(err, t('people.loadFailed')) }); }
    finally { setLoading(false); }
  }, [event.id, t]);
  useEffect(() => { void load(); }, [load]);
  // Changes made elsewhere (the kiosk, a phone, an offer taken or run out) show without reloading:
  // on coming back to the window, and every 30 seconds while it is open.
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') void load(); };
    const timer = window.setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); window.removeEventListener('focus', refresh); };
  }, [load]);
  useEffect(() => { setHeadcount(event.headcount === null ? '' : String(event.headcount)); }, [event.headcount]);

  const changed = async () => { await load(); onChanged(); };
  const run = async (action: () => Promise<string | void>, failed: string) => {
    setMessage(null);
    try { const text = await action(); if (text) setMessage({ ok: true, text }); await changed(); }
    catch (err: unknown) { setMessage({ ok: false, text: errorText(err, failed) }); }
  };

  const checkIn = (r: Registration) => run(async () => { await eventsApi.checkInRegistration(r.id); return t('people.checkedInName', { name: regName(r) }); }, t('people.checkInFailed'));
  const checkInRef = () => {
    const ref = reference.trim();
    if (!ref) return;
    void run(async () => { const r = await eventsApi.checkInByReference(event.id, ref); setReference(''); return t('people.checkedInName', { name: regName(r) }); }, t('people.refNotFound'));
  };
  /** What happened: refunded (to the card or credit), and the late-cancel fee kept or charged. */
  const cancelledText = (r: Registration, out: Awaited<ReturnType<typeof eventsApi.cancelRegistration>>) => {
    const parts = [!out.refund || out.refund.amount <= 0 ? t('people.cancelled', { name: regName(r) })
      : t(out.refund.to === 'credit' ? 'people.cancelledRefundCredit' : 'people.cancelledRefundCard', { name: regName(r), amount: formatCurrency(out.refund.amount) })];
    if (out.late_cancel?.kept) parts.push(t('people.lateFeeKept', { amount: formatCurrency(out.late_cancel.kept) }));
    if (out.late_cancel?.charged) parts.push(t(out.late_cancel.charge_status === 'charged' ? 'people.lateFeeCharged' : 'people.lateFeeOpen', { amount: formatCurrency(out.late_cancel.charged) }));
    return parts.join(' ');
  };
  // Cancel, as in the Bookings list: cancelled straight away. The event's late-cancel fee applies as an
  // appointment's cancellation policy does; what was paid is refunded where the business set it.
  const cancel = (r: Registration) => run(async () => cancelledText(r, await eventsApi.cancelRegistration(r.id, { lateFee: 'apply' })), t('people.cancelFailed'));
  // Check in with the fee still to pay: Checkout opens, and paying checks them in.
  const takePayment = (r: Registration, checkIn = false) => takePaymentFor(r.id, checkIn);
  const takePaymentFor = async (id: string, checkIn = false) => {
    try { const { order_id } = await eventsApi.openRegistrationCheckout(id, { checkIn }); navigate(`/checkout?order=${order_id}`); }
    catch (err: unknown) { void showMessage({ message: errorText(err, t('people.paymentFailed')), tone: 'error' }); }
  };
  const exportCsv = async () => {
    try {
      const blob = await eventsApi.exportAttendees(event.id);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = 'attendees.csv'; a.click();
      window.URL.revokeObjectURL(url);
    } catch { void showMessage({ message: t('people.exportFailed'), tone: 'error' }); }
  };
  const saveHeadcount = () => {
    const n = headcount.trim() === '' ? null : Math.max(0, Math.floor(Number(headcount)));
    if (n !== null && !Number.isFinite(n)) return;
    void run(async () => { await eventsApi.setHeadcount(event.id, n); return t('people.headcountSaved'); }, t('people.headcountFailed'));
  };
  // Give the place now: registered for their people, with the fee to pay at reception when there is one.
  const confirmWaiting = (w: WaitlistEntry) => run(async () => {
    await eventsApi.confirmWaitlist(w.id);
    return t('people.placeGiven', { name: `${w.first_name || ''} ${w.last_name || ''}`.trim() || w.email || '' });
  }, t('people.confirmFailed'));

  const live = regs.filter((r) => r.status !== 'cancelled');
  const paidEvent = !event.is_free && (event.fee_cents ?? 0) > 0;
  /** What the registration costs: the fee for each person it pays for. */
  const costOf = (r: Registration) => (event.fee_cents ?? 0) * chargedPeople(r);

  return (
    <div className="q-sec" id="event-people">
      <div className="q-sec-h evw-head">
        <span>{door ? t('people.titleDoor') : t('people.title', { count: live.length })}</span>
        {canAct && <span className="evw-head-actions">
          <button type="button" className="btn ghost" onClick={() => setAdding(!adding)} aria-expanded={adding}>{door ? t('people.addPerson') : t('people.register')}</button>
          <button type="button" className="btn ghost" onClick={exportCsv}>{t('people.export')}</button>
        </span>}
        {!canAct && <button type="button" className="btn ghost" onClick={exportCsv}>{t('people.export')}</button>}
      </div>
      <div className="q-sec-b">
        {message && <p className={message.ok ? 'mk-hint' : 'mk-warn'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}

        {door && (
          <div className="mk-f evw-row">
            <div className="mk-l">{t('people.headcount')}</div>
            <div className="evw-inline">
              <input type="number" min={0} value={headcount} onChange={(e) => setHeadcount(e.target.value)} aria-label={t('people.headcount')} disabled={!canAct} />
              <button type="button" className="btn sec" disabled={!canAct} onClick={saveHeadcount}>{t('people.saveCount')}</button>
            </div>
            <p className="mk-hint">{t('people.headcountHint')}</p>
          </div>
        )}

        {adding && canAct && (
          <AddPerson event={event} businessId={businessId} door={door} onTakePayment={(id) => takePaymentFor(id)}
            onClose={() => setAdding(false)}
            onDone={async (text) => { setAdding(false); setMessage({ ok: true, text }); await changed(); }} />
        )}

        {event.check_in_required && canAct && !door && (
          <div className="mk-f evw-row">
            <div className="mk-l">{t('people.checkInByReference')}</div>
            <div className="evw-inline">
              <input type="text" value={reference} onChange={(e) => setReference(e.target.value)} aria-label={t('people.checkInByReference')}
                placeholder={t('people.referencePlaceholder')} onKeyDown={(e) => { if (e.key === 'Enter') checkInRef(); }} />
              <button type="button" className="btn sec" disabled={!reference.trim()} onClick={checkInRef}>{t('people.checkIn')}</button>
            </div>
          </div>
        )}

        {loading ? <p className="mk-hint">{t('common:loading')}</p> : regs.length === 0 ? <p className="mk-hint">{door ? t('people.nobodyDoor') : t('people.nobody')}</p> : (
          <ul className="evw-list">
            {regs.map((r) => {
              const open = r.status === 'confirmed' || r.status === 'pending';
              return (
                <li key={r.id} className="evw-item">
                  <div className="evw-item-main">
                    <b>{r.customer_id ? <Link to={`/customers/${r.customer_id}`}>{regName(r)}</Link> : regName(r)}</b>
                    <small>{[r.reference_number, r.group_size > 1 ? `× ${r.group_size}` : '', paidEvent && costOf(r) > 0 ? formatCurrency(costOf(r)) : '', r.source === 'door' ? t('people.atDoor') : ''].filter(Boolean).join(' · ')}</small>
                  </div>
                  <div className="evw-item-status">
                    {/* On a paid event a place still to pay shows one badge, To pay (or Paying online). */}
                    {!(paidEvent && r.status === 'pending') && (
                      <Badge variant={r.status === 'confirmed' || r.status === 'attended' ? 'success' : r.status === 'cancelled' ? 'error' : 'warning'}>
                        {t(`people.status.${r.status}`, { defaultValue: r.status.replace('_', ' ') })}
                      </Badge>
                    )}
                    {paidEvent && r.member_enrollment_id && <Badge variant="info">{t('people.member')}</Badge>}
                    {paidEvent && r.status === 'confirmed' && costOf(r) > 0 && <Badge variant="success">{t('people.paid')}</Badge>}
                    {paidEvent && r.status === 'pending' && <Badge variant="warning">{r.pay_at === 'online' ? t('people.payingOnline') : t('people.toPay')}</Badge>}
                    {r.checked_in_at && <Badge variant="success">{t('people.checkedIn')}</Badge>}
                    {r.no_show_fee_status && <Badge variant={r.no_show_fee_status === 'charged' ? 'success' : r.no_show_fee_status === 'unpaid' ? 'warning' : 'neutral'}>{t(`people.noShowFeeBadge.${r.no_show_fee_status}`)}</Badge>}
                    {r.status === 'cancelled' && !!r.late_cancel_fee_cents && <Badge variant="neutral">{t('people.lateFeeBadge', { amount: formatCurrency(r.late_cancel_fee_cents) })}</Badge>}
                  </div>
                  {canAct && open && !r.checked_in_at && (
                    <div className="evw-item-actions">
                      {/* Exactly the Bookings list's buttons for an appointment: Check-in, Cancel, No-show (red when late). */}
                      {event.check_in_required && <ActionBtn label={t('portal:bookings.action.checkIn')} onClick={() => (r.status === 'pending' && r.pay_at !== 'online' ? takePayment(r, true) : checkIn(r))} />}
                      <ActionBtn label={t('common:cancel')} onClick={() => cancel(r)} />
                      <ActionBtn label={t('portal:bookings.action.noShow')} danger={isLateStart(event.start_time)} onClick={() => setPendingNoShow(r)} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <NoShowModal booking={pendingNoShow} businessId={businessId} onClose={() => setPendingNoShow(null)}
          api={{ preview: (id) => eventsApi.getNoShowPreview(id), mark: (id, charge) => eventsApi.markNoShow(id, charge) }}
          onDone={async ({ ok, text }) => { setMessage({ ok, text }); await changed(); }} />

        <h4 className="evw-sub">{t('people.waitlistTitle', { count: waitlist.length })}</h4>
        {waitlist.length === 0 ? <p className="mk-hint">{t('people.noWaitlist')}</p> : (
          <ul className="evw-list">
            {waitlist.map((w) => (
              <li key={w.id} className="evw-item">
                <div className="evw-item-main">
                  <b>#{w.position} · {`${w.first_name || ''} ${w.last_name || ''}`.trim() || w.email}</b>
                  <small>{[w.group_size > 1 ? `× ${w.group_size}` : '', w.status === 'notified' && w.expires_at ? t('people.offeredUntil', { until: formatDateTime(w.expires_at, timezone) }) : ''].filter(Boolean).join(' · ')}</small>
                </div>
                <div className="evw-item-status"><Badge variant={w.status === 'waiting' ? 'info' : w.status === 'notified' ? 'warning' : 'neutral'}>{t(`people.waitStatus.${w.status}`, { defaultValue: w.status })}</Badge></div>
                {canAct && (w.status === 'waiting' || w.status === 'notified') && <div className="evw-item-actions"><button type="button" className="btn" onClick={() => confirmWaiting(w)}>{t('people.confirmPlace')}</button></div>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * Register a customer (or add a person at the door): who and how many; a paid event shows its registration
 * fee and follows its Reservation Payment Rule (part 5b-2): a card held for the place (one of theirs or one
 * added now), or the fee taken at Checkout straight away.
 */
function AddPerson({ event, businessId, door, onClose, onDone, onTakePayment }: {
  event: Event; businessId: string; door: boolean; onClose: () => void; onDone: (text: string) => Promise<void>;
  onTakePayment: (registrationId: string) => void;
}) {
  const { t } = useTranslation('events');
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [size, setSize] = useState('1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const paid = !event.is_free && (event.fee_cents ?? 0) > 0;
  const rule = paid ? event.payment_rule : 'no_card';
  const [cards, setCards] = useState<PaymentMethod[]>([]);
  const [cardId, setCardId] = useState('');
  const [addingCard, setAddingCard] = useState(false);
  const owner = customer ? { owner_level: 'customer' as const, business_id: businessId, customer_id: customer.id } : null;
  useEffect(() => {
    setCards([]); setCardId(''); setAddingCard(false);
    if (!customer || rule !== 'card_required') return;
    listPaymentMethods({ owner_level: 'customer', business_id: businessId, customer_id: customer.id })
      .then((list) => { const usable = list.filter((m) => m.status === 'active' && m.method_type === 'card'); setCards(usable); setCardId(usable.find((m) => m.is_default)?.id || usable[0]?.id || ''); })
      .catch(() => setCards([]));
  }, [customer, rule, businessId]);
  const groupSize = Math.max(1, Math.floor(Number(size)) || 1);
  const ready = !!customer && !addingCard;
  const submit = async () => {
    if (!customer) return;
    setBusy(true); setError('');
    try {
      const out = await eventsApi.registerForEvent(event.id, {
        customer_id: customer.id, group_size: groupSize, ...(door ? { source: 'door' as const } : {}),
        ...(rule === 'card_required' && cardId ? { payment_method_id: cardId } : {}),
      });
      // Charged at reservation: the fee is taken at Checkout now, as for an appointment.
      if (out.take_payment) { onTakePayment(out.id); return; }
      await onDone(out.waitlisted ? t('people.addedToWaitlist', { name: customerName(customer) }) : t(door ? 'people.addedDoor' : 'people.registeredName', { name: customerName(customer) }));
    } catch (err: unknown) { setError(errorText(err, t('people.registerFailed'))); }
    finally { setBusy(false); }
  };
  return (
    <div className="evw-panel">
      <b>{door ? t('people.addPerson') : t('people.register')}</b>
      {customer ? (
        <div className="mk-card">
          <span className="av">{customerName(customer).split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()}</span>
          <div><b>{customerName(customer)}</b><small>{[customer.email, customer.phone].filter(Boolean).join(' · ')}</small></div>
          <button type="button" className="mk-x" onClick={() => setCustomer(null)} aria-label={t('people.changeCustomer')}>×</button>
        </div>
      ) : <CustomerSearch businessId={businessId} label={t('people.customer')} onPick={setCustomer} autoFocus />}
      {paid && <p className="mk-hint">{t('people.feeEach', { amount: formatCurrency(event.fee_cents ?? 0), total: formatCurrency((event.fee_cents ?? 0) * groupSize) })} {t('people.memberAdmissionHint')}</p>}
      {paid && rule !== 'no_card' && <p className="mk-hint">{t(`people.ruleHint.${rule}`)}</p>}
      {customer && owner && rule === 'card_required' && (
        <div className="mk-f">
          <label className="mk-l" htmlFor="evw-reg-card">{t('people.cardHeld')}</label>
          {cards.length > 0 && (
            <select id="evw-reg-card" value={cardId} onChange={(e) => setCardId(e.target.value)}>
              {cards.map((m) => <option key={m.id} value={m.id}>{[m.display_brand, m.display_last4 ? `•••• ${m.display_last4}` : ''].filter(Boolean).join(' ')}</option>)}
            </select>
          )}
          {cards.length === 0 && !addingCard && <p className="mk-hint">{t('people.noCard')}</p>}
          {addingCard
            ? <AddPaymentMethodInline owner={owner} allowedTypes={['card']} onCancel={() => setAddingCard(false)}
                onAdded={(m) => { setCards((c) => [...c, m]); setCardId(m.id); setAddingCard(false); }} />
            : <div><button type="button" className="btn sec" onClick={() => setAddingCard(true)}>{t('people.addCard')}</button></div>}
        </div>
      )}
      <div className="mk-f">
        <div className="mk-l">{t('people.groupSize')}</div>
        <input type="number" min={1} value={size} onChange={(e) => setSize(e.target.value)} aria-label={t('people.groupSize')} className="evw-narrow" />
      </div>
      {error && <p className="mk-warn" role="alert">{error}</p>}
      <div className="evw-inline evw-end">
        <button type="button" className="btn sec" onClick={onClose}>{t('common:cancel')}</button>
        <button type="button" className="btn" disabled={!ready || busy} onClick={submit}>{busy ? t('window.saving') : door ? t('people.addPerson') : t('people.registerButton')}</button>
      </div>
    </div>
  );
}
