import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { askConfirm, showMessage } from '../../design-system/components/feedback/dialogs';
import { Badge } from '../../design-system/components/data/Badge';
import * as eventsApi from '../../api/events';
import type { Event, Registration, WaitlistEntry } from '../../api/events';
import type { Customer } from '../../api/customers';
import { formatCurrency } from '../../utils/currency';
import { CustomerSearch, customerName } from './CustomerSearch';
import { errorText } from './eventHelpers';

/** People a registration pays for: all of them, less the member admitted by their membership (design 6.9). */
const chargedPeople = (r: Registration) => Math.max(r.group_size - (r.member_enrollment_id ? 1 : 0), 0);

const regName = (r: Registration) => `${r.first_name || ''} ${r.last_name || ''}`.trim() || r.email || '';

/**
 * Who's coming (design 6.6): the registrations with their status, paid or not and check-in, registering a
 * customer, check-in (also by reference; with the registration fee unpaid it opens Checkout), taking payment, cancelling, transferring and exporting; for an event
 * without registration a headcount and "Add a person"; and the waiting list.
 */
export function EventPeople({ event, businessId, canAct, onChanged }: {
  event: Event; businessId: string; canAct: boolean; onChanged: () => void;
}) {
  const { t } = useTranslation('events');
  const navigate = useNavigate();
  const [regs, setRegs] = useState<Registration[]>([]);
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [transferFor, setTransferFor] = useState<string | null>(null);
  const [transferTo, setTransferTo] = useState<Customer | null>(null);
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
  const cancel = async (r: Registration) => {
    if (!(await askConfirm({ message: t('people.cancelConfirm', { name: regName(r) }), confirmLabel: t('people.cancelRegistration'), destructive: true }))) return;
    await run(async () => { await eventsApi.cancelRegistration(r.id); }, t('people.cancelFailed'));
  };
  const takePayment = async (r: Registration) => {
    try { const { order_id } = await eventsApi.openRegistrationCheckout(r.id); navigate(`/checkout?order=${order_id}`); }
    catch (err: unknown) { void showMessage({ message: errorText(err, t('people.paymentFailed')), tone: 'error' }); }
  };
  const transfer = () => {
    if (!transferFor || !transferTo) return;
    const id = transferFor; const to = transferTo;
    void run(async () => { await eventsApi.transferRegistration(id, to.id); setTransferFor(null); setTransferTo(null); return t('people.transferred', { name: customerName(to) }); }, t('people.transferFailed'));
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
  const confirmWaiting = (w: WaitlistEntry) => run(async () => { await eventsApi.confirmWaitlist(w.id); }, t('people.confirmFailed'));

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
          <AddPerson event={event} businessId={businessId} door={door}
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
                    <Badge variant={r.status === 'confirmed' || r.status === 'attended' ? 'success' : r.status === 'cancelled' ? 'error' : 'warning'}>
                      {t(`people.status.${r.status}`, { defaultValue: r.status.replace('_', ' ') })}
                    </Badge>
                    {paidEvent && r.member_enrollment_id && <Badge variant="info">{t('people.member')}</Badge>}
                    {paidEvent && r.status === 'confirmed' && costOf(r) > 0 && <Badge variant="success">{t('people.paid')}</Badge>}
                    {paidEvent && r.status === 'pending' && <Badge variant="warning">{r.pay_at === 'online' ? t('people.payingOnline') : t('people.toPay')}</Badge>}
                    {r.checked_in_at && <Badge variant="success">{t('people.checkedIn')}</Badge>}
                  </div>
                  {canAct && open && (
                    <div className="evw-item-actions">
                      {event.check_in_required && r.status === 'confirmed' && !r.checked_in_at && <button type="button" className="btn" onClick={() => checkIn(r)}>{t('people.checkIn')}</button>}
                      {/* The registration fee is still to pay: checking in opens Checkout first (design 6.9). */}
                      {event.check_in_required && r.status === 'pending' && r.pay_at !== 'online' && !r.checked_in_at && <button type="button" className="btn" onClick={() => takePayment(r)} title={t('people.checkInPayFirst')}>{t('people.checkIn')}</button>}
                      {r.status === 'pending' && r.pay_at !== 'online' && <button type="button" className="btn" onClick={() => takePayment(r)}>{t('people.takePayment')}</button>}
                      <button type="button" className="btn sec" onClick={() => { setTransferFor(transferFor === r.id ? null : r.id); setTransferTo(null); }} aria-expanded={transferFor === r.id}>{t('people.transfer')}</button>
                      <button type="button" className="btn sec danger" onClick={() => cancel(r)}>{t('people.cancelRegistration')}</button>
                    </div>
                  )}
                  {transferFor === r.id && (
                    <div className="evw-item-panel">
                      {transferTo ? (
                        <div className="evw-inline">
                          <span>{t('people.transferTo', { name: customerName(transferTo) })}</span>
                          <button type="button" className="btn" onClick={transfer}>{t('people.confirmTransfer')}</button>
                          <button type="button" className="btn sec" onClick={() => setTransferTo(null)}>{t('people.chooseAnother')}</button>
                        </div>
                      ) : <CustomerSearch businessId={businessId} label={t('people.transferSearch', { name: regName(r) })} onPick={setTransferTo} autoFocus />}
                      <button type="button" className="btn sec" onClick={() => { setTransferFor(null); setTransferTo(null); }}>{t('common:cancel')}</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <h4 className="evw-sub">{t('people.waitlistTitle', { count: waitlist.length })}</h4>
        {waitlist.length === 0 ? <p className="mk-hint">{t('people.noWaitlist')}</p> : (
          <ul className="evw-list">
            {waitlist.map((w) => (
              <li key={w.id} className="evw-item">
                <div className="evw-item-main"><b>#{w.position} · {`${w.first_name || ''} ${w.last_name || ''}`.trim() || w.email}</b></div>
                <div className="evw-item-status"><Badge variant={w.status === 'waiting' ? 'info' : 'warning'}>{t(`people.waitStatus.${w.status}`, { defaultValue: w.status })}</Badge></div>
                {canAct && w.status === 'waiting' && <div className="evw-item-actions"><button type="button" className="btn" onClick={() => confirmWaiting(w)}>{t('people.confirmPlace')}</button></div>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Register a customer (or add a person at the door): who and how many; a paid event shows its registration fee. */
function AddPerson({ event, businessId, door, onClose, onDone }: {
  event: Event; businessId: string; door: boolean; onClose: () => void; onDone: (text: string) => Promise<void>;
}) {
  const { t } = useTranslation('events');
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [size, setSize] = useState('1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const paid = !event.is_free && (event.fee_cents ?? 0) > 0;
  const groupSize = Math.max(1, Math.floor(Number(size)) || 1);
  const ready = !!customer;
  const submit = async () => {
    if (!customer) return;
    setBusy(true); setError('');
    try {
      const out = await eventsApi.registerForEvent(event.id, {
        customer_id: customer.id, group_size: groupSize, ...(door ? { source: 'door' as const } : {}),
      });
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
