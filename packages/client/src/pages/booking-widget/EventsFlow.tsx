import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  findOrCreateCustomer, getEventForCustomer, getWidgetEvents, widgetEventApi, WidgetApiError,
} from '../../api/widget';
import type { WidgetBusinessInfo, WidgetCustomer, WidgetEvent, WidgetEventsTarget } from '../../api/widget';
import type { CustomerEventDetail } from '../../api/events';
import { EventRegisterPanel } from '../../components/events/EventRegisterPanel';
import { eventDateParts, eventWhen } from '../CustomerEvents';
import { LoginRegisterStep } from './LoginRegisterStep';
import { CustomerDetailsStep } from './CustomerDetailsStep';
import { ProgressIndicator } from './ProgressIndicator';
import { formatMoney } from './format';
import { sendToParent } from './postMessage';
import type { FlowStep } from './types';
import '../CustomerEvents.css';

interface Props {
  businessId: string;
  businessInfo: WidgetBusinessInfo;
  /** The snippet's id: "events" for all, a category's, a repeating event's, or one event's. */
  target: string;
}

/**
 * The booking widget opened from an event snippet (spec 51, gap 6, stage 6): the business's upcoming events
 * (skipped for one event), the event, sign in, the person's details, then registering exactly as on the
 * customer's own event page (the same panel and the same events API), and a confirmation.
 */
export function EventsFlow({ businessId, businessInfo, target }: Props) {
  const { t } = useTranslation('widget');
  const [step, setStep] = useState<FlowStep>('events');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [what, setWhat] = useState<WidgetEventsTarget | null>(null);
  const [events, setEvents] = useState<WidgetEvent[]>([]);
  const [category, setCategory] = useState('');
  const [chosen, setChosen] = useState<WidgetEvent | null>(null);
  const [customer, setCustomer] = useState<WidgetCustomer | null>(null);
  const [busy, setBusy] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);
  const [detail, setDetail] = useState<CustomerEventDetail | null>(null);
  const [panelError, setPanelError] = useState('');
  const [done, setDone] = useState<{ title: string; text: string } | null>(null);

  // One event's snippet shows that event straight away.
  const single = what?.kind === 'event';
  const steps: FlowStep[] = single ? ['event', 'auth', 'customer', 'register', 'confirmation'] : ['events', 'event', 'auth', 'customer', 'register', 'confirmation'];

  useEffect(() => {
    let off = false;
    (async () => {
      try {
        const out = await getWidgetEvents(businessId, target);
        if (off) return;
        setWhat(out.target); setEvents(out.events);
        if (out.target.kind === 'event') { setChosen(out.events[0] ?? null); setStep('event'); }
      } catch (err) {
        if (!off) setLoadError(err instanceof WidgetApiError ? err.message : t('events.loadFailed'));
      } finally { if (!off) setLoading(false); }
    })();
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, target]);

  useEffect(() => {
    if (loading) return;
    sendToParent('daystream:step_changed', { step: steps.indexOf(step) + 1, stepName: t(`step.${step}`, { lng: 'en' }) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, loading]);

  const loadDetail = useCallback(async () => {
    if (!chosen) return;
    setDetail(await getEventForCustomer(businessId, chosen.id));
  }, [businessId, chosen]);

  const categories = useMemo(() => Array.from(new Set(events.map((e) => e.category_name).filter(Boolean))) as string[], [events]);
  const shown = events.filter((e) => !category || e.category_name === category);
  // Grouped by category, in date order within each (events without one last).
  const groups = useMemo(() => {
    const out = new Map<string, WidgetEvent[]>();
    for (const e of shown) { const k = e.category_name || ''; out.set(k, [...(out.get(k) || []), e]); }
    return Array.from(out.entries()).sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
  }, [shown]);

  async function afterSignIn() {
    setBusy(true); setStepError(null);
    try { setCustomer((await findOrCreateCustomer(businessId)).customer); setStep('customer'); }
    catch (err) { setStepError(err instanceof WidgetApiError ? err.message : t('errors.generic')); }
    finally { setBusy(false); }
  }

  async function afterDetails(phone: string) {
    if (!chosen) return;
    setBusy(true); setStepError(null);
    try {
      setCustomer((await findOrCreateCustomer(businessId, phone)).customer);
      setDetail(await getEventForCustomer(businessId, chosen.id));
      setPanelError('');
      setStep('register');
    } catch (err) { setStepError(err instanceof WidgetApiError ? err.message : t('errors.generic')); }
    finally { setBusy(false); }
  }

  function finished(d: { title: string; text: string }) {
    setDone(d);
    setStep('confirmation');
    sendToParent('daystream:booking_confirmed', { serviceName: chosen?.title, startTime: chosen?.start_time, status: d.title });
  }

  if (loading) return <div className="dsw-loading">{t('init.loading')}</div>;
  if (loadError) return <div className="dsw-error-page">{loadError}</div>;

  const placesText = (e: WidgetEvent) => !e.registration_required ? t('events.justCome')
    : e.places_left !== null && e.places_left <= 0 ? t('events.fullWaitlist')
    : e.places_left === null ? t('events.noLimit') : t('events.placesLeft', { count: e.places_left });
  const priceText = (e: WidgetEvent) => (!e.is_free && e.fee_cents ? t('events.perPerson', { price: formatMoney(e.fee_cents, e.currency) }) : t('events.free'));

  return (
    <>
      <ProgressIndicator steps={steps} currentStep={step} />
      <main className="dsw-main">
        {step === 'events' && (
          <div className="dsw-step">
            <h2 className="dsw-step-title">{what?.name || t('events.title')}</h2>
            {what?.kind === 'all' && categories.length > 1 && (
              <div className="dsw-filter-chips" role="group" aria-label={t('events.category')}>
                <button type="button" className={`dsw-chip ${category === '' ? 'dsw-chip--active' : ''}`} onClick={() => setCategory('')}>{t('events.allCategories')}</button>
                {categories.map((c) => (
                  <button key={c} type="button" className={`dsw-chip ${category === c ? 'dsw-chip--active' : ''}`} onClick={() => setCategory(c)}>{c}</button>
                ))}
              </div>
            )}
            {shown.length === 0 ? <p className="dsw-step-text">{t('events.none')}</p> : groups.map(([name, list]) => (
              <div key={name || '-'}>
                {what?.kind === 'all' && categories.length > 0 && <h3 className="dsw-label">{name || t('events.other')}</h3>}
                <div className="dsw-variant-list">
                  {list.map((e) => (
                    <button key={e.id} type="button" className="dsw-variant-option" onClick={() => { setChosen(e); setStep('event'); }}>
                      <span className="dsw-variant-name">{e.title}</span>
                      <span className="dsw-variant-meta">{eventDateParts(e.start_time, e.timezone).shortDate} · {eventWhen(e.start_time, e.end_time, e.timezone)}{e.location_name ? ` · ${e.location_name}` : ''}</span>
                      <span className="dsw-variant-meta">{placesText(e)}</span>
                      <span className="dsw-price">{priceText(e)}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {step === 'event' && (chosen ? (
          <div className="dsw-step">
            {chosen.category_name && <span className="dsw-label">{chosen.category_name}</span>}
            <h2 className="dsw-step-title">{chosen.title}</h2>
            <div className="dsw-summary dsw-summary--stacked">
              <span>{eventDateParts(chosen.start_time, chosen.timezone).date} · {eventWhen(chosen.start_time, chosen.end_time, chosen.timezone)}</span>
              {chosen.location_name && <span>{chosen.location_name}{chosen.place_address ? `, ${chosen.place_address}` : ''}</span>}
              <span>{placesText(chosen)}</span>
            </div>
            {chosen.description && <p className="dsw-step-text" style={{ whiteSpace: 'pre-line' }}>{chosen.description}</p>}
            <div className="dsw-variant-single"><span>{t('events.fee')}</span><span className="dsw-price">{priceText(chosen)}</span></div>
            {chosen.registration_required
              ? <button type="button" className="dsw-btn dsw-btn--primary" onClick={() => setStep('auth')}>{t('events.continue')}</button>
              : <p className="dsw-step-notice">{t('events.justComeText')}</p>}
            {!single && <button type="button" className="dsw-btn dsw-btn--ghost" onClick={() => setStep('events')}>{t('events.back')}</button>}
          </div>
        ) : <div className="dsw-error-page">{t('events.noLongerOpen')}</div>)}

        {step === 'auth' && (
          <div>
            <LoginRegisterStep tenantId={businessInfo.tenant_id} businessId={businessId} onAuthenticated={() => { void afterSignIn(); }} onBack={() => setStep('event')} />
            {busy && <p className="dsw-step-text">{t('auth.oneMoment')}</p>}
            {stepError && <p className="dsw-step-error">{stepError}</p>}
          </div>
        )}

        {step === 'customer' && customer && (
          <CustomerDetailsStep customer={customer} isReturning={!!customer.phone} onContinue={(phone) => { void afterDetails(phone); }}
            loading={busy} error={stepError} onBack={() => setStep('auth')} />
        )}

        {step === 'register' && detail && customer && (
          <div className="dsw-step">
            <h2 className="dsw-step-title">{detail.title}</h2>
            <p className="dsw-step-text">{eventDateParts(detail.start_time, detail.timezone).date} · {eventWhen(detail.start_time, detail.end_time, detail.timezone)}{detail.location_name ? ` · ${detail.location_name}` : ''}</p>
            {panelError && <p className="dsw-step-error">{panelError}</p>}
            <EventRegisterPanel ev={detail} api={widgetEventApi(businessId, customer.id)} reload={loadDetail} onError={setPanelError} onDone={finished} />
          </div>
        )}

        {step === 'confirmation' && done && (
          <div className="dsw-step dsw-step--confirmation">
            <div className="dsw-confirmation-icon">✓</div>
            <h2 className="dsw-step-title">{done.title}</h2>
            <p className="dsw-step-text">{done.text}</p>
            <button type="button" className="dsw-btn dsw-btn--primary" onClick={() => sendToParent('daystream:close')}>{t('confirmation.done')}</button>
          </div>
        )}
      </main>
    </>
  );
}
