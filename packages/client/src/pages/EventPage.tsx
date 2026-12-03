import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Badge } from '../design-system/components/data/Badge';
import { ConfirmDialog } from '../design-system/components/feedback/ConfirmDialog';
import { QuarterTimeInput } from '../design-system/components/forms/QuarterTimeInput';
import { DateInput } from '../design-system/components/forms/DateInput';
import { CurrencyInput } from '../components/CurrencyInput';
import { LeaveGuard, confirmLeave } from '../components/unsaved/LeaveGuard';
import { EventPeople } from '../components/events/EventPeople';
import { EventFigures, ChangeNotice, EventMessages, EventHistory, useClashText } from '../components/events/EventExtras';
import {
  checkInState, diffInput, errorText, fromWallMinutes, shiftEnd, tierQuantity, wallMinutes,
} from '../components/events/eventHelpers';
import type { TierRow } from '../components/events/eventHelpers';
import * as eventsApi from '../api/events';
import type { Clash, Event as EventRecord, EventCategory, EventInput, MaterialChange, PlaceKind, TicketTier, TierEligibility } from '../api/events';
import { getBookingFilters } from '../api/bookings';
import { getLocations } from '../api/locations';
import type { Location } from '../api/locations';
import { getResources } from '../api/resources';
import type { Resource } from '../api/resources';
import { getStaffList } from '../api/staff';
import { getTaxCategories } from '../api/services';
import type { TaxCategory } from '../api/services';
import { useContextManager } from '../context/ContextManager';
import { formatCurrency } from '../utils/currency';
import { formatNumber, formatClock } from '../utils/format';
import { addDays, dayLabel, hhmm, zonedParts, zonedToIso } from '../utils/zonedTime';
import '../components/booking/AppointmentWindow.css';
import './EventPage.css';

/**
 * /bookings/events/new and /bookings/events/:id: the New Event / Event window, the same full-page pattern as
 * the appointment (spec 51, gap 6; design 6.6). `new` reads date, time, staff, location and return from the
 * address; both read `return` (a /bookings… address; default /bookings/calendar).
 */
export function EventPage({ mode }: { mode: 'new' | 'edit' }) {
  const { id } = useParams();
  const [params] = useSearchParams();
  const businessId = useContextManager().activeContext.businessId || '';
  const [timezone, setTimezone] = useState<string | null>(null);
  useEffect(() => {
    if (!businessId) { setTimezone('UTC'); return; }
    getBookingFilters(businessId).then((f) => setTimezone(f.timezone || 'UTC')).catch(() => setTimezone('UTC'));
  }, [businessId]);
  if (!timezone) return null;
  const wanted = params.get('return') || '';
  const back = wanted.startsWith('/bookings') ? wanted : '/bookings/calendar';
  return (
    <EventWindow key={mode === 'edit' ? id : 'new'} mode={mode} eventId={id} businessId={businessId} timezone={timezone} back={back}
      prefill={mode === 'new' ? {
        date: params.get('date') || undefined, time: params.get('time') || undefined,
        staffId: params.get('staff') || undefined, locationId: params.get('location') || undefined,
      } : undefined} />
  );
}

// ---------------------------------------------------------------- the form

interface StaffPick { userId: string; name: string; role: 'lead' | 'assistant' }
interface EventForm {
  title: string; categoryId: string; description: string;
  date: string; startTime: string; multiDay: boolean; endDate: string; endTime: string;
  placeKind: PlaceKind; locationId: string; resourceIds: string[]; placeName: string; placeAddress: string;
  staff: StaffPick[];
  capacity: string; noLimit: boolean;
  registrationRequired: boolean; checkInChoice: boolean | null;
  isFree: boolean; taxCategoryId: string; tiers: TierRow[];
}
interface Prefill { date?: string; time?: string; staffId?: string; locationId?: string }

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
let tierCounter = 0;
const newKey = () => `new-${++tierCounter}`;

/** A form for a new event: today (or the date asked for), a 60-minute event, free, with registration. */
function blankForm(timezone: string, p?: Prefill): EventForm {
  const now = zonedParts(new Date(), timezone);
  const date = p?.date && DATE.test(p.date) ? p.date : now.date;
  const minutes = p?.time && TIME.test(p.time) ? Number(p.time.slice(0, 2)) * 60 + Number(p.time.slice(3)) : Math.min(Math.ceil((now.minutes + 1) / 60) * 60, 22 * 60);
  const startTime = hhmm(minutes);
  const { date: endDate, time: endTime } = fromWallMinutes(wallMinutes(date, startTime) + 60);
  return {
    title: '', categoryId: '', description: '', date, startTime, multiDay: endDate !== date, endDate, endTime,
    placeKind: 'location', locationId: p?.locationId || '', resourceIds: [], placeName: '', placeAddress: '',
    staff: [], capacity: '', noLimit: true, registrationRequired: true, checkInChoice: null,
    isFree: true, taxCategoryId: '', tiers: [],
  };
}

function formFromEvent(e: EventRecord, tiers: TicketTier[], timezone: string): EventForm {
  const s = zonedParts(new Date(e.start_time), timezone);
  const en = zonedParts(new Date(e.end_time), timezone);
  return {
    title: e.title, categoryId: e.category_id || '', description: e.description || '',
    date: s.date, startTime: hhmm(s.minutes), multiDay: en.date !== s.date, endDate: en.date, endTime: hhmm(en.minutes),
    placeKind: e.place_kind, locationId: e.location_id || '', resourceIds: e.resources.map((r) => r.resource_id),
    placeName: e.place_name || '', placeAddress: e.place_address || '',
    staff: e.staff.map((s2) => ({ userId: s2.user_id, name: s2.name || '', role: s2.role })),
    capacity: e.capacity === null ? '' : String(e.capacity), noLimit: e.capacity === null,
    registrationRequired: e.registration_required, checkInChoice: e.check_in_required,
    isFree: e.is_free, taxCategoryId: e.tax_category_id || '', tiers: tiers.map(rowFromTier),
  };
}

const rowFromTier = (x: TicketTier): TierRow => ({
  key: x.id, id: x.id, name: x.name, price: x.price, quantity: x.quantity_available === null ? '' : String(x.quantity_available),
  unlimited: x.quantity_available === null, eligibility: x.eligibility_type, sold: x.sold_count,
});

const timesValid = (f: EventForm) => DATE.test(f.date) && TIME.test(f.startTime) && DATE.test(f.endDate) && TIME.test(f.endTime);

/** The event as the server takes it (design 6.6); times are the business's wall clock, sent as UTC. */
function toInput(f: EventForm, timezone: string): EventInput {
  const outside = f.placeKind === 'outside';
  return {
    title: f.title.trim(), description: f.description.trim() || null, category_id: f.categoryId || null,
    start_time: timesValid(f) ? zonedToIso(f.date, f.startTime, timezone) : undefined,
    end_time: timesValid(f) ? zonedToIso(f.endDate, f.endTime, timezone) : undefined,
    place_kind: f.placeKind, location_id: outside ? null : f.locationId || null,
    place_name: outside ? f.placeName.trim() : null, place_address: outside ? f.placeAddress.trim() || null : null,
    capacity: f.noLimit ? null : Math.floor(Number(f.capacity)),
    registration_required: f.registrationRequired,
    check_in_required: checkInState(f.registrationRequired, f.isFree, f.checkInChoice).value,
    is_free: f.isFree, tax_category_id: f.isFree ? null : f.taxCategoryId || null,
    staff: f.staff.map((s) => ({ user_id: s.userId, role: s.role })),
    resource_ids: outside ? [] : f.resourceIds,
  };
}

/** The key of what the form is missing, or null when it can be saved. */
function problemWith(f: EventForm): string | null {
  if (!f.title.trim()) return 'form.errTitle';
  if (!timesValid(f)) return 'form.errWhen';
  if (wallMinutes(f.endDate, f.endTime) <= wallMinutes(f.date, f.startTime)) return 'form.errEnd';
  if (f.placeKind === 'location' && !f.locationId) return 'form.errLocation';
  if (f.placeKind === 'outside' && !f.placeName.trim()) return 'form.errPlaceName';
  if (!f.noLimit && !(Math.floor(Number(f.capacity)) >= 1)) return 'form.errCapacity';
  if (!f.isFree && f.tiers.some((x) => !x.name.trim())) return 'form.errTierName';
  return null;
}

// ---------------------------------------------------------------- the window

function EventWindow({ mode, eventId, businessId, timezone, back, prefill }: {
  mode: 'new' | 'edit'; eventId?: string; businessId: string; timezone: string; back: string; prefill?: Prefill;
}) {
  const { t } = useTranslation('events');
  const navigate = useNavigate();
  const location = useLocation();
  const fromState = (location.state as { message?: string } | null)?.message || '';

  const [event, setEvent] = useState<EventRecord | null>(null);
  const [tiers, setTiers] = useState<TicketTier[]>([]);
  const [form, setForm] = useState<EventForm>(() => blankForm(timezone, prefill));
  const [baseline, setBaseline] = useState<EventForm>(form);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(mode === 'edit');

  const [categories, setCategories] = useState<EventCategory[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [resources, setResources] = useState<Resource[]>([]);
  const [staffList, setStaffList] = useState<Array<{ userId: string; name: string }>>([]);
  const [taxes, setTaxes] = useState<TaxCategory[]>([]);

  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(fromState);
  const [error, setError] = useState('');
  const [clashes, setClashes] = useState<Clash[]>([]);
  const [changeNotice, setChangeNotice] = useState<MaterialChange | null>(null);
  const [cancelPreview, setCancelPreview] = useState<eventsApi.CancelPreview | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const clashText = useClashText(timezone, form.date);

  const patch = useCallback((p: Partial<EventForm>) => setForm((f) => ({ ...f, ...p })), []);
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(baseline), [form, baseline]);

  // ---- loading
  useEffect(() => {
    getLocations(businessId).then((l) => setLocations(l.filter((x) => x.status === 'active' || !x.status))).catch(() => setLocations([]));
    getTaxCategories(businessId).then(setTaxes).catch(() => setTaxes([]));
    eventsApi.getEventCategories().then(setCategories).catch(() => setCategories([]));
    getResources({ business_id: businessId, status: 'active' }).then((r) => setResources(r.data)).catch(() => setResources([]));
    getStaffList({ business_id: businessId, status: 'active' }).then((r) => {
      const rows = (r.data || []) as Array<{ user_id: string | null; first_name: string; last_name: string }>;
      setStaffList(rows.filter((s) => !!s.user_id).map((s) => ({ userId: s.user_id as string, name: `${s.first_name} ${s.last_name}`.trim() })));
    }).catch(() => setStaffList([]));
  }, [businessId]);

  const loadEvent = useCallback(async (id: string, keepForm: boolean) => {
    const [e, ts] = await Promise.all([eventsApi.getEvent(id), eventsApi.getTiers(id).catch(() => [] as TicketTier[])]);
    setEvent(e); setTiers(ts);
    if (!keepForm) { const f = formFromEvent(e, ts, timezone); setForm(f); setBaseline(f); }
    return { e, ts };
  }, [timezone]);
  useEffect(() => {
    if (mode !== 'edit' || !eventId) return;
    loadEvent(eventId, false).catch(() => setLoadError(t('window.loadFailed'))).finally(() => setLoading(false));
  }, [mode, eventId, loadEvent, t]);

  // A new event: the staff member and the only location of the business, when known.
  const prefilled = useRef(false);
  useEffect(() => {
    if (mode !== 'new' || prefilled.current) return;
    if (prefill?.staffId && staffList.length) {
      const s = staffList.find((x) => x.userId === prefill.staffId);
      prefilled.current = true;
      if (s) { const next = { staff: [{ userId: s.userId, name: s.name, role: 'lead' as const }] }; setForm((f) => ({ ...f, ...next })); setBaseline((b) => ({ ...b, ...next })); }
    } else if (!prefill?.staffId) prefilled.current = true;
  }, [mode, prefill?.staffId, staffList]);
  useEffect(() => {
    if (mode !== 'new' || locations.length !== 1) return;
    const only = locations[0].id;
    setForm((f) => (f.locationId ? f : { ...f, locationId: only }));
    setBaseline((b) => (b.locationId ? b : { ...b, locationId: only }));
  }, [mode, locations]);

  // ---- clashes (criterion 14): a warning, never a block
  const clashKey = JSON.stringify([
    timesValid(form) ? [form.date, form.startTime, form.endDate, form.endTime] : null,
    form.staff.map((s) => s.userId), form.placeKind === 'location' ? [form.locationId, form.resourceIds] : null, eventId || null,
  ]);
  useEffect(() => {
    if (!timesValid(form) || wallMinutes(form.endDate, form.endTime) <= wallMinutes(form.date, form.startTime)) { setClashes([]); return undefined; }
    let off = false;
    const timer = setTimeout(() => {
      eventsApi.checkClashes({
        start_time: zonedToIso(form.date, form.startTime, timezone), end_time: zonedToIso(form.endDate, form.endTime, timezone),
        staff_ids: form.staff.map((s) => s.userId), resource_ids: form.placeKind === 'location' ? form.resourceIds : [],
        location_id: form.placeKind === 'location' ? form.locationId || null : null, event_id: eventId || null,
      }).then((c) => { if (!off) setClashes(c); }).catch(() => { if (!off) setClashes([]); });
    }, 400);
    return () => { off = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clashKey, timezone]);

  // ---- derived
  const deleted = !!event?.deleted_at;
  const readOnly = mode === 'edit' && !!event && (deleted || event.status === 'cancelled' || event.status === 'completed');
  const checkIn = checkInState(form.registrationRequired, form.isFree, form.checkInChoice);
  const problem = problemWith(form);
  const locationItems = locations;
  const roomItems = resources.filter((r) => !r.location_id || r.location_id === form.locationId);
  const statusKey = deleted ? 'deleted' : event?.status || 'draft';

  const summary = useMemo(() => {
    if (!timesValid(form)) return t('window.chooseWhen');
    const day = (d: string) => dayLabel(d, { weekday: 'short', day: 'numeric', month: 'short' });
    return form.endDate === form.date
      ? `${day(form.date)} · ${formatClock(form.startTime)}–${formatClock(form.endTime)}`
      : `${day(form.date)} ${formatClock(form.startTime)} – ${day(form.endDate)} ${formatClock(form.endTime)}`;
  }, [form, t]);
  const placeSummary = form.placeKind === 'outside'
    ? form.placeName.trim()
    : locations.find((l) => l.id === form.locationId)?.name || '';

  // ---- changing the start keeps the length
  const changeStart = (date: string, time: string) => {
    if (!timesValid(form)) { patch({ date, startTime: time }); return; }
    const end = shiftEnd({ date: form.date, time: form.startTime }, { date: form.endDate, time: form.endTime }, { date, time });
    patch({ date, startTime: time, endDate: end.date, endTime: end.time, multiDay: end.date !== date });
  };

  // ---- saving
  const leaveTo = (to: string, state?: { message: string }) => navigate(to, { replace: true, state });
  const syncTiers = async (id: string, base: TierRow[], rows: TierRow[]) => {
    let baseRows = [...base]; let formRows = [...rows];
    try {
      for (const b of base) {
        if (b.id && !rows.some((r) => r.id === b.id)) { await eventsApi.deleteTier(id, b.id); baseRows = baseRows.filter((x) => x.id !== b.id); }
      }
      for (const r of rows) {
        if (!r.id) {
          const c = await eventsApi.createTier(id, { name: r.name.trim(), price: r.price, quantity_available: tierQuantity(r), eligibility_type: r.eligibility });
          const saved = rowFromTier(c);
          formRows = formRows.map((x) => (x.key === r.key ? saved : x)); baseRows.push(saved);
        } else {
          const old = base.find((b) => b.id === r.id);
          if (old && (old.name !== r.name || old.price !== r.price || tierQuantity(old) !== tierQuantity(r))) {
            await eventsApi.updateTier(id, r.id, { name: r.name.trim(), price: r.price, quantity_available: tierQuantity(r) });
            baseRows = baseRows.map((x) => (x.id === r.id ? { ...r } : x));
          }
        }
      }
    } finally {
      setBaseline((b) => ({ ...b, tiers: baseRows }));
      setForm((f) => ({ ...f, tiers: f.tiers.map((x) => formRows.find((y) => y.key === x.key) ?? x) }));
    }
  };

  const clashSentence = (list: Clash[]) => list.map(clashText).join('; ');

  const save = async () => {
    if (problem) { setError(t(problem)); return; }
    setSaving(true); setError(''); setMessage('');
    try {
      if (mode === 'new') {
        const saved = await eventsApi.createEvent(toInput(form, timezone));
        let tierProblem = '';
        if (!form.isFree) {
          for (const r of form.tiers) {
            try { await eventsApi.createTier(saved.id, { name: r.name.trim(), price: r.price, quantity_available: tierQuantity(r), eligibility_type: r.eligibility }); }
            catch (err: unknown) { tierProblem = errorText(err, t('form.tierFailed')); break; }
          }
        }
        const text = [t('window.saved'), saved.clashes.length ? t('window.savedClashes', { clashes: clashSentence(saved.clashes) }) : '', tierProblem].filter(Boolean).join(' ');
        setBaseline(form);
        leaveTo(eventsApi.eventPath(saved.id, back), { message: text });
        return;
      }
      if (!eventId) return;
      const input = diffInput(toInput(baseline, timezone), toInput(form, timezone));
      let saved: eventsApi.SavedEvent | null = null;
      if (Object.keys(input).length) {
        saved = await eventsApi.updateEvent(eventId, input);
        setBaseline((b) => ({ ...form, tiers: b.tiers }));
      }
      if (!form.isFree) await syncTiers(eventId, baseline.tiers, form.tiers);
      const { ts } = await loadEvent(eventId, true);
      const done: EventForm = { ...form, tiers: form.isFree ? form.tiers : ts.map(rowFromTier) };
      setForm(done); setBaseline(done);
      setRefreshKey((k) => k + 1);
      const list = saved?.clashes ?? [];
      setMessage([t('window.saved'), list.length ? t('window.savedClashes', { clashes: clashSentence(list) }) : ''].filter(Boolean).join(' '));
      if (saved?.material_change) setChangeNotice(saved.material_change);
    } catch (err: unknown) {
      setError(errorText(err, t('window.saveFailed')));
    } finally { setSaving(false); }
  };

  // ---- the other actions
  const act = async (run: () => Promise<void>, failed: string) => {
    setBusy(true); setError(''); setMessage('');
    try { await run(); }
    catch (err: unknown) { setError(errorText(err, failed)); }
    finally { setBusy(false); }
  };
  const refreshEvent = async () => { if (eventId) { await loadEvent(eventId, true); setRefreshKey((k) => k + 1); } };
  const publish = () => {
    if (dirty) { setError(t('window.saveFirst')); return; }
    void act(async () => { await eventsApi.publishEvent(eventId as string); await refreshEvent(); setMessage(t('window.published')); }, t('window.publishFailed'));
  };
  const unpublish = () => act(async () => { await eventsApi.unpublishEvent(eventId as string); await refreshEvent(); setMessage(t('window.unpublished')); }, t('window.unpublishFailed'));
  const askCancel = () => act(async () => { setCancelPreview(await eventsApi.getCancelPreview(eventId as string)); }, t('window.cancelFailed'));
  const confirmCancel = () => {
    setCancelPreview(null);
    void act(async () => { await eventsApi.cancelEvent(eventId as string); await refreshEvent(); setMessage(t('window.cancelled')); }, t('window.cancelFailed'));
  };
  const doDelete = () => {
    setConfirmDelete(false);
    void act(async () => { await eventsApi.deleteEvent(eventId as string); setBaseline(form); navigate(back, { replace: true, state: { toast: t('window.deleted') } }); }, t('window.deleteFailed'));
  };
  const restore = () => act(async () => { await eventsApi.restoreEvent(eventId as string); await refreshEvent(); setMessage(t('window.restored')); }, t('window.restoreFailed'));

  const cancelText = (p: eventsApi.CancelPreview) => {
    const lines: string[] = [p.registrations === 0 ? t('cancel.nobody') : t('cancel.registrations', { count: p.registrations })];
    if (p.paid_tickets > 0) lines.push(t(p.refund_to === 'credit' ? 'cancel.refundCredit' : 'cancel.refundCard', { count: p.paid_tickets, amount: formatCurrency(p.refund_amount, p.currency) }));
    if (p.waiting > 0) lines.push(t('cancel.waiting', { count: p.waiting }));
    lines.push(t('cancel.undone'));
    return lines.join(' ');
  };

  // ---- the staff and ticket lists
  const addStaff = (userId: string) => {
    const s = staffList.find((x) => x.userId === userId);
    if (s) patch({ staff: [...form.staff, { userId: s.userId, name: s.name, role: 'lead' }] });
  };
  const setTier = (key: string, p: Partial<TierRow>) => patch({ tiers: form.tiers.map((x) => (x.key === key ? { ...x, ...p } : x)) });
  const addTier = () => patch({ tiers: [...form.tiers, { key: newKey(), name: '', price: 0, quantity: '', unlimited: true, eligibility: 'all', sold: 0 }] });
  const toggleResource = (rid: string) => patch({ resourceIds: form.resourceIds.includes(rid) ? form.resourceIds.filter((x) => x !== rid) : [...form.resourceIds, rid] });

  if (loadError) return <div className="dsa evw" style={{ padding: 'var(--space-lg)', maxWidth: '1240px', margin: '0 auto' }}><p className="mk-warn" role="alert">{loadError}</p><button type="button" className="btn sec" onClick={() => navigate(back)}>{t('window.close')}</button></div>;
  if (loading) return <div className="dsa evw" style={{ padding: 'var(--space-lg)' }}><p className="mk-hint">{t('common:loading')}</p></div>;

  const off = readOnly || saving;
  const saved = mode === 'edit' ? event : null;
  const status = (
    <Badge variant={statusKey === 'published' ? 'success' : statusKey === 'cancelled' || statusKey === 'deleted' ? 'error' : 'neutral'}>{t(`window.status.${statusKey}`)}</Badge>
  );
  const eligLabel = (v: TierEligibility) => t(`form.who.${v}`);

  return (
    <div className="dsa evw" style={{ padding: 'var(--space-lg)', maxWidth: '1240px', margin: '0 auto' }}>
      <LeaveGuard when={dirty && !readOnly} />
      <div className="mk-app">
        <div className="mk-title">
          <span>{mode === 'new' ? t('window.newEvent') : t('window.event')} {mode === 'edit' && <small>{form.title}</small>} {mode === 'edit' && status}</span>
        </div>
        {readOnly && <p className="mk-warn">{deleted ? t('window.readOnlyDeleted') : t('window.readOnlyEnded')}</p>}
        {saved && <EventFigures event={saved} refreshKey={refreshKey} />}

        <div className="nd-cols">
          <div className="q-col">
            <section className="q-sec" aria-labelledby="evw-about">
              <div className="q-sec-h" id="evw-about"><b className="n">1</b> {t('form.about')}</div>
              <div className="q-sec-b">
                <div className="mk-f">
                  <label className="mk-l" htmlFor="evw-title">{t('form.title')}<span className="evw-req" aria-hidden="true">*</span></label>
                  <input id="evw-title" type="text" value={form.title} onChange={(e) => patch({ title: e.target.value })} required aria-required="true" disabled={off} />
                </div>
                <div className="mk-f">
                  <label className="mk-l" htmlFor="evw-category">{t('form.category')}</label>
                  <select id="evw-category" value={form.categoryId} onChange={(e) => patch({ categoryId: e.target.value })} disabled={off}>
                    <option value="">{t('form.noCategory')}</option>
                    {form.categoryId && !categories.some((c) => c.id === form.categoryId) && <option value={form.categoryId}>{event?.category_name || '—'}</option>}
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div className="mk-f">
                  <label className="mk-l" htmlFor="evw-description">{t('form.description')}</label>
                  <textarea id="evw-description" rows={5} value={form.description} onChange={(e) => patch({ description: e.target.value })} placeholder={t('form.descriptionPlaceholder')} disabled={off} />
                </div>
              </div>
            </section>

            <section className="q-sec" aria-labelledby="evw-staff">
              <div className="q-sec-h" id="evw-staff"><b className="n">2</b> {t('form.staff')}</div>
              <div className="q-sec-b">
                {form.staff.length === 0 && <p className="mk-hint">{t('form.noStaff')}</p>}
                {form.staff.map((s) => (
                  <div key={s.userId} className="evw-staffrow">
                    <b>{s.name || staffList.find((x) => x.userId === s.userId)?.name || '—'}</b>
                    <select value={s.role} aria-label={t('form.roleOf', { name: s.name })} disabled={off}
                      onChange={(e) => patch({ staff: form.staff.map((x) => (x.userId === s.userId ? { ...x, role: e.target.value === 'assistant' ? 'assistant' : 'lead' } : x)) })}>
                      <option value="lead">{t('form.lead')}</option>
                      <option value="assistant">{t('form.assistant')}</option>
                    </select>
                    <button type="button" className="btn sec" disabled={off} onClick={() => patch({ staff: form.staff.filter((x) => x.userId !== s.userId) })} aria-label={t('form.removeStaff', { name: s.name })}>{t('form.remove')}</button>
                  </div>
                ))}
                {staffList.some((x) => !form.staff.some((s) => s.userId === x.userId)) && (
                  <div className="mk-f">
                    <label className="mk-l" htmlFor="evw-addstaff">{t('form.addStaff')}</label>
                    <select id="evw-addstaff" value="" onChange={(e) => { if (e.target.value) addStaff(e.target.value); }} disabled={off}>
                      <option value="">{t('form.chooseStaff')}</option>
                      {staffList.filter((x) => !form.staff.some((s) => s.userId === x.userId)).map((x) => <option key={x.userId} value={x.userId}>{x.name}</option>)}
                    </select>
                  </div>
                )}
              </div>
            </section>
          </div>

          <div className="q-col">
            <section className="q-sec" aria-labelledby="evw-when">
              <div className="q-sec-h" id="evw-when"><b className="n">3</b> {t('form.whenWhere')}</div>
              <div className="q-sec-b">
                <div className="evw-grid">
                  <div className="mk-f">
                    <label className="mk-l" htmlFor="evw-date">{t('form.date')}<span className="evw-req" aria-hidden="true">*</span></label>
                    <DateInput id="evw-date" value={form.date} onChange={(v) => changeStart(v, form.startTime)} required disabled={off} />
                  </div>
                  <div className="mk-f">
                    <div className="mk-l">{t('form.startTime')}<span className="evw-req" aria-hidden="true">*</span></div>
                    <QuarterTimeInput value={form.startTime} onChange={(v) => changeStart(form.date, v)} aria-label={t('form.startTime')} required />
                  </div>
                  <div className="mk-f">
                    <div className="mk-l">{t('form.endTime')}<span className="evw-req" aria-hidden="true">*</span></div>
                    <QuarterTimeInput value={form.endTime} onChange={(v) => patch({ endTime: v })} aria-label={t('form.endTime')} required />
                  </div>
                </div>
                <label className="evw-check">
                  <input type="checkbox" checked={form.multiDay} disabled={off}
                    onChange={(e) => patch({ multiDay: e.target.checked, endDate: e.target.checked ? addDays(form.date, 1) : form.date })} />
                  <span>{t('form.severalDays')}</span>
                </label>
                {form.multiDay && (
                  <div className="mk-f evw-narrow-field">
                    <label className="mk-l" htmlFor="evw-enddate">{t('form.endDate')}</label>
                    <DateInput id="evw-enddate" min={form.date} value={form.endDate} onChange={(v) => patch({ endDate: v })} disabled={off} />
                  </div>
                )}
                <p className="mk-hint">{t('form.timezoneHint', { timezone })}</p>

                <div className="mk-f">
                  <div className="mk-l">{t('form.place')}</div>
                  <div className="chips" role="group" aria-label={t('form.place')}>
                    <button type="button" className="ch" aria-pressed={form.placeKind === 'location'} disabled={off} onClick={() => patch({ placeKind: 'location' })}>{t('form.atLocation')}</button>
                    <button type="button" className="ch" aria-pressed={form.placeKind === 'outside'} disabled={off} onClick={() => patch({ placeKind: 'outside' })}>{t('form.somewhereElse')}</button>
                  </div>
                </div>
                {form.placeKind === 'location' ? (
                  <>
                    <div className="mk-f evw-narrow-field">
                      <label className="mk-l" htmlFor="evw-location">{t('form.location')}<span className="evw-req" aria-hidden="true">*</span></label>
                      <select id="evw-location" value={form.locationId} required aria-required="true" disabled={off}
                        onChange={(e) => patch({ locationId: e.target.value, resourceIds: form.resourceIds.filter((rid) => { const r = resources.find((x) => x.id === rid); return !r?.location_id || r.location_id === e.target.value; }) })}>
                        <option value="">{t('form.chooseLocation')}</option>
                        {locationItems.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                      </select>
                    </div>
                    {roomItems.length > 0 && (
                      <div className="mk-f">
                        <div className="mk-l">{t('form.rooms')}</div>
                        <div className="chips" role="group" aria-label={t('form.rooms')}>
                          {roomItems.map((r) => <button key={r.id} type="button" className="ch" aria-pressed={form.resourceIds.includes(r.id)} disabled={off} onClick={() => toggleResource(r.id)}>{r.name}</button>)}
                        </div>
                        <p className="mk-hint">{t('form.roomsHint')}</p>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="evw-grid evw-grid2">
                    <div className="mk-f">
                      <label className="mk-l" htmlFor="evw-placename">{t('form.placeName')}<span className="evw-req" aria-hidden="true">*</span></label>
                      <input id="evw-placename" type="text" value={form.placeName} onChange={(e) => patch({ placeName: e.target.value })} placeholder={t('form.placeNamePlaceholder')} required aria-required="true" disabled={off} />
                    </div>
                    <div className="mk-f">
                      <label className="mk-l" htmlFor="evw-placeaddress">{t('form.placeAddress')}</label>
                      <input id="evw-placeaddress" type="text" value={form.placeAddress} onChange={(e) => patch({ placeAddress: e.target.value })} disabled={off} />
                    </div>
                  </div>
                )}

                {clashes.length > 0 && (
                  <div className="evw-clash" role="status" aria-live="polite">
                    <b>{t('clash.title')}</b>
                    <ul>{clashes.map((c, i) => <li key={`${c.kind}-${c.booking_id || c.event_id || i}-${i}`}>{clashText(c)}</li>)}</ul>
                    <p className="mk-hint">{t('clash.hint')}</p>
                  </div>
                )}
              </div>
            </section>

            <section className="q-sec" aria-labelledby="evw-places">
              <div className="q-sec-h" id="evw-places"><b className="n">4</b> {t('form.placesRegistration')}</div>
              <div className="q-sec-b">
                <div className="evw-grid evw-grid2">
                  <div className="mk-f">
                    <label className="mk-l" htmlFor="evw-capacity">{t('form.capacity')}</label>
                    <input id="evw-capacity" type="number" min={1} value={form.noLimit ? '' : form.capacity} disabled={off || form.noLimit}
                      onChange={(e) => patch({ capacity: e.target.value })} placeholder={form.noLimit ? t('form.noLimit') : ''} />
                  </div>
                  <label className="evw-check evw-check-end">
                    <input type="checkbox" checked={form.noLimit} disabled={off} onChange={(e) => patch({ noLimit: e.target.checked, capacity: e.target.checked ? '' : form.capacity })} />
                    <span>{t('form.noLimit')}</span>
                  </label>
                </div>
                <label className="evw-switch">
                  <input type="checkbox" role="switch" checked={form.registrationRequired} disabled={off} onChange={(e) => patch({ registrationRequired: e.target.checked })} />
                  <span>{t('form.registrationRequired')}<small>{form.registrationRequired ? t('form.registrationOn') : t('form.registrationOff')}</small></span>
                </label>
                <label className="evw-switch">
                  <input type="checkbox" role="switch" checked={checkIn.value} disabled={off || checkIn.locked} onChange={(e) => patch({ checkInChoice: e.target.checked })} />
                  <span>{t('form.checkInRequired')}{checkIn.locked && <small>{t('form.checkInPaid')}</small>}</span>
                </label>
              </div>
            </section>

            <section className="q-sec" aria-labelledby="evw-price">
              <div className="q-sec-h" id="evw-price"><b className="n">5</b> {t('form.price')}</div>
              <div className="q-sec-b">
                <div className="chips" role="group" aria-label={t('form.price')}>
                  <button type="button" className="ch" aria-pressed={form.isFree} disabled={off} onClick={() => patch({ isFree: true })}>{t('form.free')}</button>
                  <button type="button" className="ch" aria-pressed={!form.isFree} disabled={off} onClick={() => patch({ isFree: false, tiers: form.tiers.length ? form.tiers : [{ key: newKey(), name: '', price: 0, quantity: '', unlimited: true, eligibility: 'all', sold: 0 }] })}>{t('form.paid')}</button>
                </div>
                {!form.isFree && (
                  <>
                    <div className="mk-l">{t('form.tickets')}</div>
                    {form.tiers.length === 0 && <p className="mk-hint">{t('form.noTickets')}</p>}
                    {form.tiers.map((r, i) => (
                      <div key={r.key} className="evw-tier">
                        <div className="evw-grid evw-grid-tier">
                          <div className="mk-f">
                            <label className="mk-l" htmlFor={`evw-tn-${r.key}`}>{t('form.ticketName')}<span className="evw-req" aria-hidden="true">*</span></label>
                            <input id={`evw-tn-${r.key}`} type="text" value={r.name} placeholder={t('form.ticketNameExample')} onChange={(e) => setTier(r.key, { name: e.target.value })} disabled={off} />
                          </div>
                          <div className="mk-f">
                            <label className="mk-l" htmlFor={`evw-tp-${r.key}`}>{t('form.ticketPrice')}</label>
                            <CurrencyInput id={`evw-tp-${r.key}`} value={r.price} onChange={(c) => setTier(r.key, { price: c })} disabled={off} />
                          </div>
                          <div className="mk-f">
                            <label className="mk-l" htmlFor={`evw-tq-${r.key}`}>{t('form.ticketQuantity')}</label>
                            <input id={`evw-tq-${r.key}`} type="number" min={1} value={r.unlimited ? '' : r.quantity} placeholder={r.unlimited ? t('form.noLimit') : ''}
                              disabled={off || r.unlimited} onChange={(e) => setTier(r.key, { quantity: e.target.value })} />
                          </div>
                          <label className="evw-check evw-check-end">
                            <input type="checkbox" checked={r.unlimited} disabled={off} onChange={(e) => setTier(r.key, { unlimited: e.target.checked })} />
                            <span>{t('form.noLimit')}</span>
                          </label>
                          <div className="mk-f">
                            <label className="mk-l" htmlFor={`evw-te-${r.key}`}>{t('form.whoCanBuy')}</label>
                            <select id={`evw-te-${r.key}`} value={r.eligibility} disabled={off || !!r.id} onChange={(e) => setTier(r.key, { eligibility: e.target.value as TierEligibility })}>
                              <option value="all">{eligLabel('all')}</option>
                              <option value="members_only">{eligLabel('members_only')}</option>
                              <option value="first_time">{eligLabel('first_time')}</option>
                            </select>
                          </div>
                          <div className="evw-tier-end">
                            {r.id && <small className="mk-hint">{t('form.sold', { sold: r.sold, total: r.unlimited ? '∞' : r.quantity })}</small>}
                            <button type="button" className="btn sec" disabled={off} onClick={() => patch({ tiers: form.tiers.filter((x) => x.key !== r.key) })} aria-label={t('form.removeTicket', { number: i + 1 })}>{t('form.remove')}</button>
                          </div>
                        </div>
                      </div>
                    ))}
                    <div><button type="button" className="btn sec" disabled={off} onClick={addTier}>{t('form.addTicket')}</button></div>
                    <div className="mk-f evw-narrow-field">
                      <label className="mk-l" htmlFor="evw-tax">{t('form.tax')}</label>
                      <select id="evw-tax" value={form.taxCategoryId} onChange={(e) => patch({ taxCategoryId: e.target.value })} disabled={off}>
                        <option value="">{t('form.defaultTax')}</option>
                        {taxes.map((tx) => <option key={tx.id} value={tx.id}>{tx.name} ({formatNumber(tx.rate / 100)}%)</option>)}
                      </select>
                    </div>
                  </>
                )}
              </div>
            </section>
          </div>
        </div>

        {saved && <EventPeople event={saved} tiers={tiers} businessId={businessId} canAct={!readOnly} onChanged={() => { void refreshEvent(); }} />}
        {saved && <EventMessages event={saved} canAct={!readOnly} />}
        {saved && eventId && <EventHistory eventId={eventId} timezone={timezone} refreshKey={refreshKey} />}

        {error && <p className="mk-warn" role="alert">{error}</p>}

        <div className="q-confirm evw-bar">
          <div className="q-ctext">
            <b>{form.title.trim() || t('window.untitled')} · {summary}</b>
            <span>{placeSummary || t('window.noPlaceYet')}</span>
            {message && <span role="status" className="evw-msg">{message}</span>}
          </div>
          <div className="q-cbtns">
            {mode === 'edit' && event && !deleted && (
              <>
                {event.status === 'draft' && <button type="button" className="btn" disabled={busy} onClick={publish}>{t('window.publish')}</button>}
                {event.status === 'published' && event.registrations_count === 0 && event.waiting === 0 && <button type="button" className="btn sec" disabled={busy} onClick={unpublish}>{t('window.unpublish')}</button>}
                {event.status === 'published' && <button type="button" className="btn sec danger" disabled={busy} onClick={askCancel}>{t('window.cancelEvent')}</button>}
                <button type="button" className="btn sec danger" disabled={busy} onClick={() => setConfirmDelete(true)}>{t('window.delete')}</button>
                <span className="q-cdiv" aria-hidden="true" />
              </>
            )}
            {mode === 'edit' && deleted && <><button type="button" className="btn" disabled={busy} onClick={restore}>{t('window.restore')}</button><span className="q-cdiv" aria-hidden="true" /></>}
            <button type="button" className="btn ghost" onClick={() => confirmLeave(() => navigate(back))}>{t('window.close')}</button>
            {!readOnly && <button type="button" className="btn" disabled={saving || (mode === 'edit' && !dirty)} onClick={save}>{saving ? t('window.saving') : mode === 'new' ? t('window.createEvent') : t('window.saveChanges')}</button>}
          </div>
        </div>
      </div>

      <ConfirmDialog open={!!cancelPreview} onClose={() => setCancelPreview(null)} onConfirm={confirmCancel}
        title={t('cancel.title')} message={cancelPreview ? cancelText(cancelPreview) : ''} confirmLabel={t('window.cancelEvent')} cancelLabel={t('cancel.keep')} />
      <ConfirmDialog open={confirmDelete} onClose={() => setConfirmDelete(false)} onConfirm={doDelete}
        title={t('window.deleteTitle')} message={t('window.deleteMessage')} confirmLabel={t('window.delete')} cancelLabel={t('cancel.keep')} />
      {changeNotice && event && <ChangeNotice event={event} notice={changeNotice} timezone={timezone} onClose={() => setChangeNotice(null)} />}
    </div>
  );
}
