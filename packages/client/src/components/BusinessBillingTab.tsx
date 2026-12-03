import { useState, useEffect, useCallback } from 'react';
import { useTranslation, Trans } from 'react-i18next';
import { Button } from '../design-system/components/actions/Button';
import { CurrencyInput } from './CurrencyInput';
import { PaymentMethods } from './PaymentMethods';
import { formatCurrency } from '../utils/currency';
import { formatDate } from '../utils/format';
import * as payApi from '../api/payments';
import type { BusinessCredit } from '../api/payments';
import { DateInput } from '../design-system/components/forms/DateInput';

/**
 * BusinessBillingTab — Section B (Tenant → Business) billing for a single business,
 * rendered inside the business window's Billing tab. Tenant-admin only. The direct
 * mirror of TenantBillingTab one level down.
 *
 * Holds: the negotiated plan (flat / % of net collections / cap / intro / billing
 * day), the Business Payment Account (reuses the shared PaymentMethods component,
 * owner_level='business'), the itemized charge history, credits with carry-forward,
 * and a manual "Charge now" action for a chosen cycle.
 */

interface Props {
  businessId: string;
  tenantId: string;
  currency: string;
}

// Month numbers 1-12, shown as short month names in the language shown.
const MONTH_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const monthName = (m: number) => formatDate(new Date(Date.UTC(2000, m - 1, 15)), { month: 'short', timeZone: 'UTC' });

export function BusinessBillingTab({ businessId, tenantId, currency }: Props) {
  const { t } = useTranslation('tenant');
  const [credits, setCredits] = useState<BusinessCredit[]>([]);
  const [creditBalance, setCreditBalance] = useState(0);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Plan form (cents where monetary).
  const [flat, setFlat] = useState(0);
  const [pct, setPct] = useState('0');
  const [capEnabled, setCapEnabled] = useState(false);
  const [capAmount, setCapAmount] = useState(0);
  const [capAppliesTo, setCapAppliesTo] = useState<'percentage' | 'combined'>('combined');
  const [introMonths, setIntroMonths] = useState('0');
  const [introFlat, setIntroFlat] = useState(0);
  const [introPct, setIntroPct] = useState('0');
  const [billingDay, setBillingDay] = useState('1');
  const [planStartDate, setPlanStartDate] = useState('');
  const [savingPlan, setSavingPlan] = useState(false);

  // Credit form.
  const [creditAmount, setCreditAmount] = useState(0);
  const [creditReason, setCreditReason] = useState('');
  const [issuingCredit, setIssuingCredit] = useState(false);

  // Charge-now form. Defaults to the current month/year (1-12; getUTCMonth is
  // 0-indexed, so +1 to match the option values).
  const now = new Date();
  const [chargeYear, setChargeYear] = useState(now.getUTCFullYear());
  const [chargeMonth, setChargeMonth] = useState(now.getUTCMonth() + 1);
  const [charging, setCharging] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [p, c, cr] = await Promise.all([
        payApi.getBusinessPlan(businessId),
        payApi.getBusinessCharges(businessId),
        payApi.getBusinessCredits(businessId),
      ]);
      setCreditBalance(c.creditBalance);
      setCredits(cr);
      if (p) {
        setFlat(p.flat_amount_cents);
        setPct(String(parseFloat(p.percentage_rate)));
        setCapEnabled(p.cap_amount_cents != null);
        setCapAmount(p.cap_amount_cents ?? 0);
        setCapAppliesTo(p.cap_applies_to);
        setIntroMonths(String(p.intro_period_months));
        setIntroFlat(p.intro_flat_amount_cents);
        setIntroPct(String(parseFloat(p.intro_percentage_rate)));
        setBillingDay(String(p.billing_day));
        setPlanStartDate(p.plan_start_date ? String(p.plan_start_date).slice(0, 10) : '');
      }
    } catch {
      setMsg({ ok: false, text: t('billing.loadFailed') });
    } finally { setLoading(false); }
  }, [businessId]);

  useEffect(() => { load(); }, [load]);

  async function handleSavePlan() {
    setSavingPlan(true); setMsg(null);
    try {
      await payApi.saveBusinessPlan(businessId, {
        flatAmountCents: flat,
        percentageRate: parseFloat(pct) || 0,
        capAmountCents: capEnabled ? capAmount : null,
        capAppliesTo,
        introPeriodMonths: parseInt(introMonths, 10) || 0,
        introFlatAmountCents: introFlat,
        introPercentageRate: parseFloat(introPct) || 0,
        billingDay: parseInt(billingDay, 10) || 1,
        planStartDate: planStartDate || undefined,
      });
      setMsg({ ok: true, text: t('billing.planSaved') });
      await load();
    } catch (err: any) {
      setMsg({ ok: false, text: err?.response?.data?.error || t('billing.planSaveFailed') });
    } finally { setSavingPlan(false); }
  }

  async function handleIssueCredit() {
    if (creditAmount <= 0 || !creditReason.trim()) {
      setMsg({ ok: false, text: t('billing.creditNeeded') });
      return;
    }
    setIssuingCredit(true); setMsg(null);
    try {
      await payApi.issueBusinessCredit(businessId, creditAmount, creditReason.trim());
      setCreditAmount(0); setCreditReason('');
      setMsg({ ok: true, text: t('billing.creditIssued') });
      await load();
    } catch (err: any) {
      setMsg({ ok: false, text: err?.response?.data?.error || t('billing.creditFailed') });
    } finally { setIssuingCredit(false); }
  }

  async function handleChargeNow() {
    setCharging(true); setMsg(null);
    try {
      const r = await payApi.chargeBusinessNow(businessId, chargeYear, chargeMonth, currency);
      const label = r.status === 'settled' ? t('billing.chargeSettled', { ref: r.referenceNumber })
        : r.status === 'pending' ? t('billing.chargePending', { ref: r.referenceNumber })
        : r.status === 'zero' ? t('billing.chargeZero', { ref: r.referenceNumber })
        : t('billing.chargeFailed', { ref: r.referenceNumber, reason: r.failureReason ?? '' });
      setMsg({ ok: r.status !== 'failed', text: label });
      await load();
    } catch (err: any) {
      const code = err?.response?.data?.code;
      setMsg({ ok: false, text: code === 'NO_PLAN' ? t('billing.noPlan') : (err?.response?.data?.error || t('billing.chargeFailedGeneric')) });
    } finally { setCharging(false); }
  }

  if (loading) return <p style={styles.muted}>{t('billing.loading')}</p>;

  return (
    <div style={styles.wrap}>
      {msg && (
        <p style={{ ...styles.msg, color: msg.ok ? 'var(--color-success, #17794A)' : 'var(--color-error, #C4291C)' }}>{msg.text}</p>
      )}

      <div style={styles.grid}>
        {/* ---- Plan editor ---- */}
        <section style={styles.card}>
          <h4 style={styles.cardTitle}>{t('billing.planTitle')}</h4>
          <p style={styles.help}>{t('billing.planHelp')}</p>

          <div style={styles.row2}>
            <Field label={t('billing.flatAmount')}>
              <CurrencyInput style={styles.input} value={flat} onChange={setFlat} />
            </Field>
            <Field label={t('billing.percentage')}>
              <input style={styles.input} value={pct} onChange={(e) => setPct(e.target.value.replace(/[^0-9.]/g, ''))} inputMode="decimal" />
            </Field>
          </div>

          <div style={styles.capRow}>
            <label style={styles.checkLabel}>
              <input type="checkbox" checked={capEnabled} onChange={(e) => setCapEnabled(e.target.checked)} />
              {t('billing.cap')}
            </label>
            {capEnabled && (
              <div style={styles.row2}>
                <Field label={t('billing.capAmount')}>
                  <CurrencyInput style={styles.input} value={capAmount} onChange={setCapAmount} />
                </Field>
                <Field label={t('billing.capAppliesTo')}>
                  <select style={styles.input} value={capAppliesTo} onChange={(e) => setCapAppliesTo(e.target.value as any)}>
                    <option value="combined">{t('billing.capCombined')}</option>
                    <option value="percentage">{t('billing.capPercentageOnly')}</option>
                  </select>
                </Field>
              </div>
            )}
          </div>

          <div style={styles.row3}>
            <Field label={t('billing.introMonths')}>
              <input style={styles.input} value={introMonths} onChange={(e) => setIntroMonths(e.target.value.replace(/\D/g, ''))} inputMode="numeric" />
            </Field>
            <Field label={t('billing.introFlat')}>
              <CurrencyInput style={styles.input} value={introFlat} onChange={setIntroFlat} />
            </Field>
            <Field label={t('billing.introRate')}>
              <input style={styles.input} value={introPct} onChange={(e) => setIntroPct(e.target.value.replace(/[^0-9.]/g, ''))} inputMode="decimal" />
            </Field>
          </div>

          <div style={styles.row2}>
            <Field label={t('billing.billingDay')}>
              <input style={styles.input} value={billingDay} onChange={(e) => setBillingDay(e.target.value.replace(/\D/g, '').slice(0, 2))} inputMode="numeric" />
            </Field>
            <Field label={t('billing.planStart')}>
              <DateInput style={styles.input} value={planStartDate} onChange={(v) => setPlanStartDate(v)} />
            </Field>
          </div>
          <p style={styles.help}>{t('billing.introHelp')}</p>

          <div style={styles.actions}>
            <Button variant="primary" size="sm" loading={savingPlan} onClick={handleSavePlan}>{t('billing.savePlan')}</Button>
          </div>
        </section>

        {/* ---- Payment account ---- */}
        <section style={styles.card}>
          <PaymentMethods
            owner={{ owner_level: 'business', business_id: businessId, ...(tenantId ? { tenant_id: tenantId } : {}) }}
            allowedTypes={['card', 'bank_draw']}
            title={t('billing.paymentMethodsTitle')}
          />
        </section>
      </div>

      {/* ---- Charge now + credits ---- */}
      <div style={styles.grid}>
        <section style={styles.card}>
          <h4 style={styles.cardTitle}>{t('billing.chargeNowTitle')}</h4>
          <p style={styles.help}>{t('billing.chargeNowHelp')}</p>
          <div style={styles.row2}>
            <Field label={t('billing.year')}>
              <input style={styles.input} value={chargeYear} onChange={(e) => setChargeYear(parseInt(e.target.value.replace(/\D/g, '') || '0', 10))} inputMode="numeric" />
            </Field>
            <Field label={t('billing.month')}>
              <select style={styles.input} value={chargeMonth} onChange={(e) => setChargeMonth(parseInt(e.target.value, 10))}>
                {MONTH_NUMBERS.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
              </select>
            </Field>
          </div>
          <div style={styles.actions}>
            <Button variant="outline" size="sm" loading={charging} onClick={handleChargeNow}>{t('billing.chargeCycle')}</Button>
          </div>
        </section>

        <section style={styles.card}>
          <h4 style={styles.cardTitle}>{t('billing.creditsTitle')}</h4>
          <p style={styles.help}><Trans t={t} i18nKey="billing.carryForward" values={{ amount: formatCurrency(creditBalance, currency) }} components={[<strong key="s" />]} /></p>
          <div style={styles.row2}>
            <Field label={t('billing.amount')}>
              <CurrencyInput style={styles.input} value={creditAmount} onChange={setCreditAmount} />
            </Field>
            <Field label={t('billing.reason')}>
              <input style={styles.input} value={creditReason} onChange={(e) => setCreditReason(e.target.value)} placeholder={t('billing.reasonPlaceholder')} />
            </Field>
          </div>
          <div style={styles.actions}>
            <Button variant="outline" size="sm" loading={issuingCredit} onClick={handleIssueCredit}>{t('billing.issueCredit')}</Button>
          </div>
          {(() => {
            const active = credits.filter((c) => c.remaining_cents > 0);
            if (active.length === 0) {
              return <p style={styles.help}>{t('billing.noCredits')}</p>;
            }
            return (
              <>
                <p style={styles.help}>{t('billing.creditsRemaining', { count: active.length })}</p>
                <ul style={styles.scrollList}>
                  {active.map((c) => (
                    <li key={c.id} style={styles.listItem}>
                      <span>{t('billing.creditLine', { amount: formatCurrency(c.amount_cents, currency), reason: c.reason })}</span>
                      <span style={styles.help}>{t('billing.creditLeft', { amount: formatCurrency(c.remaining_cents, currency) })}</span>
                    </li>
                  ))}
                </ul>
              </>
            );
          })()}
        </section>
      </div>

    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={styles.field}>
      <label style={styles.label}>{label}</label>
      {children}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 'var(--space-md)' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 'var(--space-md)' },
  card: { background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: 'var(--space-md)' },
  cardTitle: { fontSize: 'var(--font-size-base)', fontWeight: 'var(--font-weight-bold)' as any, margin: '0 0 var(--space-xs)', color: 'var(--color-text)' },
  field: { display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, minWidth: 0 },
  label: { fontSize: 'var(--font-size-sm)', fontWeight: 'var(--font-weight-medium)' as any, color: 'var(--color-text)' },
  input: { width: '100%', boxSizing: 'border-box', padding: '8px 12px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', color: 'var(--color-text)', fontFamily: 'var(--font-family)', fontSize: 'var(--font-size-sm)' },
  row2: { display: 'flex', gap: 'var(--space-sm)' },
  row3: { display: 'flex', gap: 'var(--space-sm)' },
  capRow: { display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)', margin: 'var(--space-sm) 0' },
  checkLabel: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: 'var(--font-size-sm)', color: 'var(--color-text)' },
  actions: { display: 'flex', gap: 'var(--space-sm)', alignItems: 'center', marginTop: 'var(--space-sm)' },
  help: { fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', margin: '0 0 var(--space-sm)' },
  muted: { fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)' },
  msg: { fontSize: 'var(--font-size-sm)', margin: 0 },
  scrollList: { listStyle: 'none', margin: 'var(--space-xs) 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '160px', overflowY: 'auto', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)' },
  listItem: { display: 'flex', justifyContent: 'space-between', gap: 'var(--space-sm)', fontSize: 'var(--font-size-sm)', color: 'var(--color-text)', padding: '6px 10px', borderBottom: '1px solid var(--color-border)' },
};
