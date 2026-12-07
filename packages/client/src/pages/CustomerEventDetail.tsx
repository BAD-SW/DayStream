import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ListEmpty } from '../design-system/components/data/ListRow';
import { Alert } from '../design-system/components/feedback/Alert';
import { useContextManager } from '../context/ContextManager';
import * as eventsApi from '../api/events';
import { apiClient } from '../api/client';
import type { CustomerEventDetail as Detail } from '../api/events';
import { eventDateParts, refundWording } from './CustomerEvents';
import { errorText } from '../components/events/eventHelpers';
import { EventRegisterPanel } from '../components/events/EventRegisterPanel';
import type { EventRegisterApi } from '../components/events/EventRegisterPanel';
import './CustomerEvents.css';

function hoursWording(h: number, t: TFunction) {
  return h % 24 === 0 && h >= 24 ? t('eventDetail.days', { count: h / 24 }) : t('eventDetail.hours', { count: h });
}

/** The customer's pages reach the server through the app's API (the widget has its own). */
const portalApi: EventRegisterApi = {
  // My own customer record for registering: the API resolves the person's record at the hosting business.
  customerId: async () => (await apiClient.get('/v1/profile/customer')).data.data?.id,
  beginCardSession: eventsApi.beginEventCardSession,
  register: eventsApi.registerForEvent,
  pay: eventsApi.payRegistration,
  cancel: eventsApi.cancelMyRegistration,
  leaveWaitlist: eventsApi.leaveWaitlist,
};

export function CustomerEventDetail() {
  const { t } = useTranslation('portal');
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const businessId = useContextManager().activeContext.businessId;
  const [ev, setEv] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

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

  return (
    <div>
      <button className="cev-back" onClick={() => navigate('/events')}>{t('eventDetail.backToEvents')}</button>
      {error && <Alert variant="error">{error}</Alert>}
      <div className="cev-detail">
        <EventFacts ev={ev} showHost={businessId !== ev.host_business_id} />
        <EventRegisterPanel ev={ev} api={portalApi} reload={load} onError={setError} onSeeMine={() => navigate('/events?tab=mine')} />
      </div>
    </div>
  );
}

/** What the event is: when, where, who hosts it, what it is about and the cancellation policy. Shared with the booking widget. */
export function EventFacts({ ev, showHost }: { ev: Detail; showHost: boolean }) {
  const { t } = useTranslation('portal');
  const s = eventDateParts(ev.start_time, ev.timezone);
  const e = eventDateParts(ev.end_time, ev.timezone);
  const policy = ev.cancellation.allowed && ev.cancellation.hours_before !== null
    ? t('eventDetail.policy', { time: hoursWording(ev.cancellation.hours_before, t), where: refundWording(ev.cancellation.refund_to) })
    : t('eventDetail.policyNone');
  return (
    <div className="cev-panel">
      {ev.category_name && <span className="cev-type">{ev.category_name}</span>}
      <h1 className="cev-title" style={{ fontSize: 'var(--page-title-size)' }}>{ev.title}</h1>
      <dl className="cev-facts">
        <dt>{t('eventDetail.date')}</dt><dd>{s.date}</dd>
        <dt>{t('eventDetail.time')}</dt><dd>{s.time}–{e.time}</dd>
        {ev.location_name && <><dt>{t('eventDetail.location')}</dt><dd>{ev.location_name}{ev.place_address ? <><br />{ev.place_address}</> : null}</dd></>}
        {ev.host_business_name && showHost && <><dt>{t('eventDetail.hostedBy')}</dt><dd>{ev.host_business_name}</dd></>}
      </dl>
      <h2 className="cev-h">{t('eventDetail.about')}</h2>
      <p className="cev-p">{ev.description || t('eventDetail.noDescription')}</p>
      <h2 className="cev-h">{t('eventDetail.policyHeading')}</h2>
      <p className="cev-p">{policy}</p>
    </div>
  );
}
