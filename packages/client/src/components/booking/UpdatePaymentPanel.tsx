import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import * as bookingsApi from '../../api/bookings';
import type { AppointmentPayment, BenefitOption, BenefitRef } from '../../api/bookings';
import { listPaymentMethods } from '../../api/payments';
import type { PaymentMethod } from '../../api/payments';
import { AddPaymentMethodInline } from '../AddPaymentMethodInline';
import { describeBenefit } from './BenefitChooser';

// ============================================================
// Update payment (spec 51, gap 22; owner, 26 Nov 2026): how a saved appointment will be paid, changed
// between a card on file, a new card, a bank account (SEPA / ACH) and a membership or package, in any
// direction. Saved at once, apart from the rest of the page. The server refuses it once the appointment
// is paid, while Checkout is open, after it ends and for a walk-in.
// ============================================================

type Choice = 'onfile' | 'card' | 'bank' | 'benefit';

const methodLabel = (m: { method_type?: string; display_brand: string | null; display_last4: string | null }) =>
  `${m.display_brand || i18n.t(m.method_type === 'bank_draw' ? 'booking:payment.bankAccount' : 'booking:payment.card')} ···· ${m.display_last4 || ''}`.trim();

/** How it is paid now, in words. */
export function describePayment(p: AppointmentPayment): string {
  if (p.kind === 'card' || p.kind === 'bank') {
    const label = methodLabel({ method_type: p.kind === 'bank' ? 'bank_draw' : 'card', display_brand: p.brand, display_last4: p.last4 });
    return i18n.t(p.kind === 'bank' ? 'booking:updatePayment.nowBank' : 'booking:updatePayment.nowCard', { label });
  }
  if (p.kind === 'membership') return i18n.t('booking:updatePayment.nowMembership', { name: p.benefit_name || '' });
  if (p.kind === 'package') return i18n.t('booking:updatePayment.nowPackage', { name: p.benefit_name || '' });
  return i18n.t('booking:updatePayment.nowNone');
}

export function UpdatePaymentPanel({ businessId, bookingId, customerId, customerFirstName, serviceId, variantId, startTime, participants, payment, onClose, onChanged }: {
  businessId: string; bookingId: string; customerId: string; customerFirstName: string;
  serviceId: string; variantId: string; startTime: string; participants: number;
  payment: AppointmentPayment;
  onClose: () => void;
  onChanged: (payment: AppointmentPayment, message: string) => void;
}) {
  const { t } = useTranslation('booking');
  const owner = { owner_level: 'customer' as const, business_id: businessId, customer_id: customerId };
  const [methods, setMethods] = useState<PaymentMethod[] | null>(null);
  const [options, setOptions] = useState<BenefitOption[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [cardId, setCardId] = useState('');
  const [bankId, setBankId] = useState('');
  const [benefit, setBenefit] = useState<BenefitRef | null>(null);
  const [adding, setAdding] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let off = false;
    Promise.all([
      listPaymentMethods(owner),
      bookingsApi.getBookingBenefits(businessId, { customerId, serviceId, variantId, startTime, participants, bookingId }),
    ]).then(([saved, b]) => {
      if (off) return;
      setMethods(saved.filter((m) => m.status === 'active' && (m.method_type === 'card' || m.method_type === 'bank_draw')));
      setOptions(b.options.filter((o) => o.covers || bookingsApi.sameRef(o, payment.benefit)));
    }).catch(() => { if (!off) setLoadFailed(true); });
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, bookingId, customerId, serviceId, variantId, startTime, participants]);

  const cards = (methods || []).filter((m) => m.method_type === 'card');
  const banks = (methods || []).filter((m) => m.method_type === 'bank_draw');
  useEffect(() => {
    // Start on another card or account than the one held, when there is one.
    if (!cardId && cards.length) setCardId((cards.find((c) => c.id !== payment.payment_method_id) || cards[0]).id);
    if (!bankId && banks.length) setBankId((banks.find((c) => c.id !== payment.payment_method_id) || banks[0]).id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [methods]);

  const pick = (c: Choice) => {
    setChoice(c); setAgreed(false); setError('');
    setAdding(c === 'card' || (c === 'bank' && banks.length === 0));
    if (c === 'benefit' && !benefit) {
      const first = options.find((o) => o.covers && !bookingsApi.sameRef(o, payment.benefit)) || options.find((o) => o.covers);
      setBenefit(first ? { kind: first.kind, source_id: first.source_id, item_id: first.item_id } : null);
    }
  };

  const added = (m: PaymentMethod) => {
    setMethods((list) => [m, ...(list || []).filter((x) => x.id !== m.id)]);
    if (m.method_type === 'bank_draw') { setBankId(m.id); setChoice('bank'); } else { setCardId(m.id); setChoice('onfile'); }
    setAdding(false);
  };

  const chosenMethodId = choice === 'onfile' ? cardId : choice === 'bank' ? bankId : '';
  const chosenMethod = (methods || []).find((m) => m.id === chosenMethodId);
  const unchanged = choice === 'benefit'
    ? bookingsApi.sameRef(benefit, payment.benefit)
    : !!chosenMethodId && chosenMethodId === payment.payment_method_id;
  const ready = !adding && !saving && !unchanged && (choice === 'benefit' ? !!benefit : !!chosenMethodId && agreed);

  const save = async () => {
    setSaving(true); setError('');
    try {
      const next = await bookingsApi.changeAppointmentPayment(bookingId, businessId,
        choice === 'benefit' && benefit ? { benefit } : { payment_method_id: chosenMethodId });
      onChanged(next, t('updatePayment.done', { method: describePayment(next) }));
    } catch (err: unknown) {
      const e = (err as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
      setError(typeof e === 'string' ? e : t('updatePayment.failed'));
      setSaving(false);
    }
  };

  const tiles: Array<[Choice, string, string]> = [
    ...(cards.length ? [['onfile', t('payment.cardOnFile'), methodLabel(cards.find((c) => c.id === cardId) || cards[0])] as [Choice, string, string]] : []),
    ['card', t('payment.newCard'), t('payment.newCardHint')],
    ['bank', t('payment.bankAccount'), banks.length ? methodLabel(banks.find((b) => b.id === bankId) || banks[0]) : t('payment.bankHint')],
    ...(options.some((o) => o.covers) ? [['benefit', t('updatePayment.membershipOrPackage'), t('updatePayment.available', { count: options.filter((o) => o.covers).length })] as [Choice, string, string]] : []),
  ];

  return (
    <div className="q-endpanel" role="group" aria-label={t('updatePayment.title')}>
      <b>{t('updatePayment.title')}</b>
      <p className="mk-hint">{describePayment(payment)}</p>
      {loadFailed ? <p className="mk-warn">{t('updatePayment.loadFailed')}</p> : !methods ? <p className="mk-hint">{t('updatePayment.loading')}</p> : (
        <>
          <span className="q-lab">{t('updatePayment.payWith')}</span>
          <div className="pay-tiles">
            {tiles.map(([v, title, sub]) => (
              <button key={v} type="button" className="svc pay-tile" aria-pressed={choice === v} onClick={() => pick(v)}>{title}<small>{sub}</small></button>
            ))}
          </div>
          {choice && (
            <div className="pay-det">
              {adding ? (
                <AddPaymentMethodInline key={choice} owner={owner} allowedTypes={[choice === 'bank' ? 'bank_draw' : 'card']}
                  onAdded={added} onCancel={() => { setAdding(false); if (choice === 'card' || banks.length === 0) setChoice(null); }} />
              ) : choice === 'benefit' ? (
                <div className="pay-uses" role="radiogroup" aria-label={t('updatePayment.membershipOrPackage')}>
                  {options.map((o) => (
                    <label key={`${o.kind}:${o.source_id}:${o.item_id}`} className="pay-use">
                      <input type="radio" name="update-payment-benefit" disabled={!o.covers} checked={bookingsApi.sameRef(o, benefit)}
                        onChange={() => setBenefit({ kind: o.kind, source_id: o.source_id, item_id: o.item_id })} />
                      <span><b>{o.name}</b> <small>{t('benefit.kindDetail', { kind: o.kind === 'membership' ? t('benefit.membership') : t('benefit.package'), detail: o.covers ? describeBenefit(o) : o.reason })}</small></span>
                    </label>
                  ))}
                </div>
              ) : (
                <>
                  {choice === 'onfile' && cards.length > 1 && (
                    <select value={cardId} onChange={(e) => { setCardId(e.target.value); setAgreed(false); }} aria-label={t('payment.cardOnFile')}>
                      {cards.map((c) => <option key={c.id} value={c.id}>{methodLabel(c)}</option>)}
                    </select>
                  )}
                  {choice === 'bank' && banks.length > 1 && (
                    <select value={bankId} onChange={(e) => { setBankId(e.target.value); setAgreed(false); }} aria-label={t('payment.bankAccount')}>
                      {banks.map((b) => <option key={b.id} value={b.id}>{methodLabel(b)}</option>)}
                    </select>
                  )}
                  {chosenMethod && !unchanged && <p className="mk-hint">{t('payment.keptNotCharged', { label: methodLabel(chosenMethod) })}</p>}
                  {chosenMethod && !unchanged && (
                    <label className="pay-use">
                      <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                      {' '}{t(choice === 'bank' ? 'payment.agreeBank' : 'payment.agreeCard', { name: customerFirstName })}
                    </label>
                  )}
                </>
              )}
              {unchanged && !adding && <p className="mk-hint">{t('updatePayment.same')}</p>}
            </div>
          )}
          <p className="mk-hint">{t('updatePayment.savedAtOnce')}</p>
        </>
      )}
      {error && <p className="mk-warn" role="alert">{error}</p>}
      <div style={{ display: 'flex', gap: 'var(--space-sm)', justifyContent: 'flex-end' }}>
        <button type="button" className="btn sec" disabled={saving} onClick={onClose}>{t('updatePayment.keep')}</button>
        <button type="button" className="btn" disabled={!ready} onClick={save}>{saving ? t('updatePayment.saving') : t('updatePayment.save')}</button>
      </div>
    </div>
  );
}
