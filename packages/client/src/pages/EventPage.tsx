import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Badge } from '../design-system/components/data/Badge';
import { ConfirmDialog } from '../design-system/components/feedback/ConfirmDialog';
import { QuarterTimeInput } from '../design-system/components/forms/QuarterTimeInput';
import { DateInput } from '../design-system/components/forms/DateInput';
import { CurrencyInput } from '../components/CurrencyInput';
import { PAYMENT_RULE_OPTIONS } from '../api/services';
import type { PaymentRule } from '../api/services';
import { LeaveGuard, confirmLeave } from '../components/unsaved/LeaveGuard';
import { EventPeople } from '../components/events/EventPeople';
import { EventFigures, ChangeNotice, EventMessages, EventHistory, useClashText } from '../components/events/EventExtras';
import { RepeatFields, RepeatPreview, useRepeatSummary } from '../components/events/EventRepeat';
import { ScopeDialog, SessionsNotice } from '../components/events/EventScope';
import { blankRepeat, repeatChanged, repeatFromSchedule, repeatProblem, toRepeatInput, weekdayOf } from '../components/events/repeatHelpers';
import type { RepeatForm } from '../components/events/repeatHelpers';
import {
  checkInState, diffInput, errorText, fitToRoom, fromWallMinutes, roomLimit, shiftEnd, wallMinutes,
} from '../components/events/eventHelpers';
import * as eventsApi from '../api/events';
import type { Clash, Event as EventRecord, EventCategory, EventInput, MaterialChange, PlaceKind, RepeatInput, Schedule, Scope, SessionMaterialChange, WhoCanRegister } from '../api/events';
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
import { formatNumber, formatClock, formatDay } from '../utils/format';
import { addDays, dayLabel, hhmm, zonedParts, zonedToIso } from '../utils/zonedTime';
import { CopyWidgetSnippetButton } from '../components/CopyWidgetSnippetButton';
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
  /** The registration fee per person in cents (0: not set yet); who may register themselves. */
  isFree: boolean; fee: number; taxCategoryId: string; whoCanRegister: WhoCanRegister;
  /** Hours a waiting-list offer holds the place (paid events). */
  offerHoldHours: string;
  /** The Reservation Payment Rule (paid events). */
  paymentRule: PaymentRule;
  /** Late-cancel fee (cents, 0 none) and from how many hours before the start; no-show fee (cents, 0 none). */
  lateFee: number; lateHours: string; noShowFee: number;
  repeat: RepeatForm;
}
interface Prefill { date?: string; time?: string; staffId?: string; locationId?: string }

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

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
    isFree: true, fee: 0, taxCategoryId: '', whoCanRegister: 'everyone', offerHoldHours: '4', paymentRule: 'no_card', lateFee: 0, lateHours: '24', noShowFee: 0, repeat: blankRepeat(date),
  };
}

function formFromEvent(e: EventRecord, timezone: string, schedule: Schedule | null): EventForm {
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
    isFree: e.is_free, fee: e.fee_cents ?? 0, taxCategoryId: e.tax_category_id || '', whoCanRegister: e.who_can_register || 'everyone',
    offerHoldHours: String(e.offer_hold_hours ?? 4), paymentRule: e.payment_rule || 'no_card',
    lateFee: e.late_cancel_fee_cents ?? 0, lateHours: String(e.late_cancel_hours ?? 24), noShowFee: e.no_show_fee_cents ?? 0,
    repeat: schedule ? repeatFromSchedule(schedule) : blankRepeat(s.date),
  };
}

/** A waiting-list offer hold of 1 to 168 whole hours, or null. */
const validHold = (v: string): number | null => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 168 ? n : null; };
/** A paid event with a limit and registration has a waiting list whose offers are held (stage 5b). */
const usesOffers = (f: EventForm) => !f.isFree && !f.noLimit && f.registrationRequired;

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
    is_free: f.isFree, fee_cents: f.isFree || f.fee <= 0 ? null : f.fee, who_can_register: f.whoCanRegister,
    offer_hold_hours: validHold(f.offerHoldHours) ?? undefined,
    payment_rule: f.isFree ? 'no_card' : f.paymentRule,
    // Paid events only (owner); the no-show fee only when the rule takes a card without charging it.
    // The late-cancel fee needs a rule that takes a card (Not required for reservation cannot charge it).
    late_cancel_fee_cents: !f.isFree && f.paymentRule !== 'no_card' && f.lateFee > 0 ? f.lateFee : null,
    late_cancel_hours: !f.isFree && f.paymentRule !== 'no_card' && f.lateFee > 0 ? Math.floor(Number(f.lateHours)) : null,
    no_show_fee_cents: !f.isFree && f.paymentRule === 'card_required' && f.noShowFee > 0 ? f.noShowFee : null,
    tax_category_id: f.isFree ? null : f.taxCategoryId || null,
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
  if (!f.isFree && !(f.fee > 0)) return 'form.errFee';
  if (usesOffers(f) && validHold(f.offerHoldHours) === null) return 'form.errOfferHold';
  if (!f.isFree && f.paymentRule !== 'no_card' && f.lateFee > 0 && !(Number.isInteger(Number(f.lateHours)) && Number(f.lateHours) >= 1 && Number(f.lateHours) <= 720)) return 'form.errLateHours';
  const repeat = repeatProblem(f.repeat, f.date);
  if (repeat) return repeat;
  return null;
}

// ---------------------------------------------------------------- the window

function EventWindow({ mode, eventId, businessId, timezone, back, prefill }: {
  mode: 'new' | 'edit'; eventId?: string; businessId: string; timezone: string; back: string; prefill?: Prefill;
}) {
  const { t } = useTranslation('events');
  const navigate = useNavigate();
  const location = useLocation();
  const navState = location.state as { message?: string; notices?: SessionMaterialChange[] } | null;
  const fromState = navState?.message || '';

  const [event, setEvent] = useState<EventRecord | null>(null);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [scopeAsk, setScopeAsk] = useState<'save' | 'publish' | 'unpublish' | 'cancel' | null>(null);
  const [cancelScope, setCancelScope] = useState<Scope>('this');
  const [editRepeat, setEditRepeat] = useState(false);
  const [sessionNotice, setSessionNotice] = useState<SessionMaterialChange[]>(navState?.notices ?? []);
  const [form, setForm] = useState<EventForm>(() => blankForm(timezone, prefill));
  const [baseline, setBaseline] = useState<EventForm>(form);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(mode === 'edit');

  const [categories, setCategories] = useState<EventCategory[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [resources, setResources] = useState<Resource[]>([]);
  // A capacity typed above what the event's resource holds was brought down to it: say so.
  const [capped, setCapped] = useState(false);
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
  const summarise = useRepeatSummary();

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
    const e = await eventsApi.getEvent(id);
    const sch = e.schedule_id ? await eventsApi.getSchedule(e.schedule_id).catch(() => null) : null;
    setEvent(e); setSchedule(sch);
    if (!keepForm) { const f = formFromEvent(e, timezone, sch); setForm(f); setBaseline(f); }
    return { e };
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
  // An event in a room takes at most what the room holds, and never no limit (owner, Dec 2026).
  const limit = roomLimit(resources, form.resourceIds, form.placeKind === 'outside');
  const overRoom = !!limit && (form.noLimit || Math.floor(Number(form.capacity)) > limit.capacity);
  const problem = problemWith(form) ?? (overRoom ? 'form.errCapacityRoom' : null);
  const problemValues = limit ? { name: limit.name, capacity: limit.capacity } : {};
  const locationItems = locations;
  const roomItems = resources.filter((r) => !r.location_id || r.location_id === form.locationId);
  const statusKey = deleted ? 'deleted' : event?.status || 'draft';

  // ---- repeating (stage 2): a session of a repeating event, or an event that can be made to repeat
  const isSession = mode === 'edit' && !!event?.schedule_id;
  const canRepeat = !readOnly && (mode === 'new' || (!!event && !event.schedule_id && (event.status === 'draft' || event.status === 'published')));
  const baseRepeat = useMemo(() => (schedule ? repeatFromSchedule(schedule) : null), [schedule]);
  const repeatEdited = isSession && !!baseRepeat && repeatChanged(form.repeat, baseRepeat);
  const repeatInput = toRepeatInput(form.repeat, form.date);
  const scheduleRepeat = schedule && baseRepeat ? toRepeatInput(baseRepeat, schedule.starts_on.slice(0, 10)) : null;
  const repeatLine = scheduleRepeat ? summarise(scheduleRepeat) : '';
  /** What the preview needs of the event: when, who and where (it is asked again when these change). */
  const previewEvent = (() => {
    if (!timesValid(form) || wallMinutes(form.endDate, form.endTime) <= wallMinutes(form.date, form.startTime)) return null;
    if (form.placeKind === 'location' && !form.locationId) return null;
    const full = toInput(form, timezone);
    return {
      start_time: zonedToIso(form.date, form.startTime, timezone), end_time: zonedToIso(form.endDate, form.endTime, timezone),
      place_kind: full.place_kind, location_id: full.location_id, staff: full.staff, resource_ids: full.resource_ids,
    };
  })();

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
    // the one weekday of the repeat follows the event's day until the person picks others
    const follow = !isSession && form.repeat.weekdays.length === 1 && form.repeat.weekdays[0] === weekdayOf(form.date);
    const repeat = follow ? { ...form.repeat, weekdays: [weekdayOf(date)] } : form.repeat;
    if (!timesValid(form)) { patch({ date, startTime: time, repeat }); return; }
    const end = shiftEnd({ date: form.date, time: form.startTime }, { date: form.endDate, time: form.endTime }, { date, time });
    patch({ date, startTime: time, endDate: end.date, endTime: end.time, multiDay: end.date !== date, repeat });
  };
  const patchRepeat = (p: Partial<RepeatForm>) => setForm((f) => {
    const next = { ...f.repeat, ...p };
    if (p.ends === 'on' && !next.endsOn) next.endsOn = addDays(f.date, 56);
    return { ...f, repeat: next };
  });

  // ---- saving
  const leaveTo = (to: string, state?: { message: string }) => navigate(to, { replace: true, state });
  const clashSentence = (list: Clash[]) => list.map(clashText).join('; ');
  const clashingSessions = (list: eventsApi.SessionClashes[]) => list.filter((c) => c.clashes.length > 0).length;
  /** "12 sessions made. 2 clash with other bookings." for a schedule just made. */
  const madeText = (made: { schedule: Schedule; clashes: eventsApi.SessionClashes[] }) => {
    const clashing = clashingSessions(made.clashes);
    return [t('window.sessionsMade', { count: made.schedule.sessions.filter((s) => !s.deleted).length }),
      clashing ? t('repeat.previewClashes', { count: clashing }) : ''].filter(Boolean).join(' ');
  };

  /** Save: a session of a repeating event first asks which sessions the change is for. */
  const startSave = () => {
    if (problem) { setError(t(problem, problemValues)); return; }
    if (isSession) { setScopeAsk('save'); return; }
    void save('this');
  };

  /** This and later sessions: the details changed (the registration fee among them) and the repeat if it changed. */
  const saveLater = async (id: string) => {
    const input = diffInput(toInput(baseline, timezone), toInput(form, timezone));
    const body: EventInput & { repeat?: RepeatInput } = { ...input };
    if (repeatEdited) {
      const rep = toRepeatInput(form.repeat, form.date);
      if (rep) body.repeat = rep;
    }
    const r = await eventsApi.updateLaterSessions(id, body);
    const bits = [
      r.changed > 0 ? t('later.changed', { count: r.changed }) : '',
      r.remade > 0 ? t('later.remade', { count: r.remade }) : '',
      r.removed > 0 ? t('later.removed', { count: r.removed }) : '',
    ].filter(Boolean);
    const happened = bits.length ? bits.join(', ').replace(/^./, (c) => c.toLocaleUpperCase()) + '.' : t('later.none');
    const clashing = clashingSessions(r.clashes);
    const text = [t('window.saved'), happened, clashing ? t('later.clashes', { count: clashing }) : ''].filter(Boolean).join(' ');
    if (!r.event_id || r.event_id !== id) {
      // the session that stands for this one has another id (it moved to another weekday): open it
      setBaseline(form);
      navigate(r.event_id ? eventsApi.eventPath(r.event_id, back) : back, { replace: true, state: { message: text, notices: r.material_changes } });
      return;
    }
    await loadEvent(id, false);
    setEditRepeat(false);
    setRefreshKey((k) => k + 1);
    setMessage(text);
    if (r.material_changes.length) setSessionNotice(r.material_changes);
  };

  const save = async (scope: Scope) => {
    if (problem) { setError(t(problem, problemValues)); return; }
    setSaving(true); setError(''); setMessage('');
    try {
      if (mode === 'new') {
        const saved = await eventsApi.createEvent(toInput(form, timezone));
        let openId = saved.id;
        let text = [t('window.saved'), saved.clashes.length ? t('window.savedClashes', { clashes: clashSentence(saved.clashes) }) : ''].filter(Boolean).join(' ');
        const rep = toRepeatInput(form.repeat, form.date);
        if (rep) {
          // the event is saved first, so a failed repeat leaves the event to open and try again
          try {
            const made = await eventsApi.createSchedule({ from_event_id: saved.id, repeat: rep });
            openId = made.first_event_id || saved.id;
            text = [t('window.saved'), madeText(made)].filter(Boolean).join(' ');
          } catch (err: unknown) {
            text = [text, t('window.repeatFailed', { reason: errorText(err, '') })].join(' ').trim();
          }
        }
        setBaseline(form);
        leaveTo(eventsApi.eventPath(openId, back), { message: text });
        return;
      }
      if (!eventId) return;
      if (scope === 'later') { await saveLater(eventId); return; }
      const input = diffInput(toInput(baseline, timezone), toInput(form, timezone));
      let saved: eventsApi.SavedEvent | null = null;
      if (Object.keys(input).length) {
        saved = await eventsApi.updateEvent(eventId, input);
        setBaseline(form);
      }
      await loadEvent(eventId, true);
      setBaseline(form);
      setRefreshKey((k) => k + 1);
      const list = saved?.clashes ?? [];
      let text = [t('window.saved'), list.length ? t('window.savedClashes', { clashes: clashSentence(list) }) : ''].filter(Boolean).join(' ');
      const rep = canRepeat && !isSession ? toRepeatInput(form.repeat, form.date) : null;
      if (rep) {
        // a saved single event that now repeats: it becomes the first session
        try {
          const made = await eventsApi.createSchedule({ from_event_id: eventId, repeat: rep });
          text = [t('window.saved'), madeText(made)].join(' ');
          await loadEvent(eventId, false);
          setRefreshKey((k) => k + 1);
        } catch (err: unknown) {
          text = [text, t('window.repeatFailed', { reason: errorText(err, '') })].join(' ').trim();
        }
      }
      setMessage(text);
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
  const publish = (scope: Scope) => {
    if (dirty) { setError(t('window.saveFirst')); return; }
    void act(async () => {
      const r = await eventsApi.publishEvent(eventId as string, scope);
      await refreshEvent();
      setMessage(scope === 'later' && typeof r.published === 'number' ? t('window.publishedLater', { count: r.published }) : t('window.published'));
    }, t('window.publishFailed'));
  };
  const unpublish = (scope: Scope) => act(async () => {
    const r = await eventsApi.unpublishEvent(eventId as string, scope);
    await refreshEvent();
    setMessage(scope === 'later' && typeof r.unpublished === 'number' ? t('window.unpublishedLater', { count: r.unpublished }) : t('window.unpublished'));
  }, t('window.unpublishFailed'));
  const askCancel = (scope: Scope) => {
    setCancelScope(scope);
    return act(async () => { setCancelPreview(await eventsApi.getCancelPreview(eventId as string, scope)); }, t('window.cancelFailed'));
  };
  const confirmCancel = () => {
    setCancelPreview(null);
    void act(async () => {
      const r = await eventsApi.cancelEvent(eventId as string, cancelScope);
      await refreshEvent();
      setMessage(cancelScope === 'later' && typeof r.cancelled === 'number' ? t('window.cancelledLater', { count: r.cancelled }) : t('window.cancelled'));
    }, t('window.cancelFailed'));
  };
  const doDelete = () => {
    setConfirmDelete(false);
    void act(async () => { await eventsApi.deleteEvent(eventId as string); setBaseline(form); navigate(back, { replace: true, state: { toast: t('window.deleted') } }); }, t('window.deleteFailed'));
  };
  const restore = () => act(async () => { await eventsApi.restoreEvent(eventId as string); await refreshEvent(); setMessage(t('window.restored')); }, t('window.restoreFailed'));
  /** The answer of the "This session / This and later sessions" question. */
  const chosen = (scope: Scope) => {
    const ask = scopeAsk;
    setScopeAsk(null);
    if (ask === 'save') void save(scope);
    else if (ask === 'publish') publish(scope);
    else if (ask === 'unpublish') void unpublish(scope);
    else if (ask === 'cancel') void askCancel(scope);
  };

  const cancelText = (p: eventsApi.CancelPreview) => {
    const lines: string[] = cancelScope === 'later' && typeof p.sessions === 'number' ? [t('cancel.sessions', { count: p.sessions })] : [];
    lines.push(p.registrations === 0 ? t('cancel.nobody') : t('cancel.registrations', { count: p.registrations }));
    if (p.paid_registrations > 0) lines.push(t(p.refund_to === 'credit' ? 'cancel.refundCredit' : 'cancel.refundCard', { count: p.paid_registrations, amount: formatCurrency(p.refund_amount, p.currency) }));
    if (p.waiting > 0) lines.push(t('cancel.waiting', { count: p.waiting }));
    lines.push(t('cancel.undone'));
    return lines.join(' ');
  };

  // ---- the staff list
  const addStaff = (userId: string) => {
    const s = staffList.find((x) => x.userId === userId);
    if (s) patch({ staff: [...form.staff, { userId: s.userId, name: s.name, role: 'lead' }] });
  };
  // Choosing a resource fits the capacity to it: no limit or more than it holds become what it holds.
  const toggleResource = (rid: string) => {
    const ids = form.resourceIds.includes(rid) ? form.resourceIds.filter((x) => x !== rid) : [...form.resourceIds, rid];
    setCapped(false);
    patch({ resourceIds: ids, ...fitToRoom(form.capacity, form.noLimit, roomLimit(resources, ids, form.placeKind === 'outside')) });
  };

  if (loadError) return <div className="dsa evw" style={{ padding: 'var(--space-lg)', maxWidth: '1240px', margin: '0 auto' }}><p className="mk-warn" role="alert">{loadError}</p><button type="button" className="btn sec" onClick={() => navigate(back)}>{t('window.close')}</button></div>;
  if (loading) return <div className="dsa evw" style={{ padding: 'var(--space-lg)' }}><p className="mk-hint">{t('common:loading')}</p></div>;

  const off = readOnly || saving;
  const saved = mode === 'edit' ? event : null;
  const status = (
    <Badge variant={statusKey === 'published' ? 'success' : statusKey === 'cancelled' || statusKey === 'deleted' ? 'error' : 'neutral'}>{t(`window.status.${statusKey}`)}</Badge>
  );

  return (
    <div className="dsa evw" style={{ padding: 'var(--space-lg)', maxWidth: '1240px', margin: '0 auto' }}>
      <LeaveGuard when={dirty && !readOnly} />
      <div className="mk-app">
        <div className="mk-title">
          <span>{mode === 'new' ? t('window.newEvent') : t('window.event')} {mode === 'edit' && <small>{form.title}</small>} {mode === 'edit' && status}</span>
          {/* The same Copy widget snippet as a service (stage 6); a repeating event's opens its upcoming sessions. */}
          {mode === 'edit' && event && !readOnly && (
            <CopyWidgetSnippetButton productId={event.schedule_id || event.id} productName={event.title} action="register"
              enabled={event.status === 'published'} disabledReason={t('snippet.publishFirst')} />
          )}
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
            <section className="q-sec" aria-labelledby="evw-when">
              <div className="q-sec-h" id="evw-when"><b className="n">3</b> {t('form.whoWhenWhere')}</div>
              <div className="q-sec-b">
                <div className="mk-f evw-narrow-field">
                  <label className="mk-l" htmlFor="evw-who">{t('form.whoCanRegister')}</label>
                  <select id="evw-who" value={form.whoCanRegister} onChange={(e) => patch({ whoCanRegister: e.target.value as WhoCanRegister })} disabled={off} aria-describedby="evw-who-hint">
                    <option value="everyone">{t('form.whoCan.everyone')}</option>
                    <option value="members">{t('form.whoCan.members')}</option>
                    <option value="first_time">{t('form.whoCan.first_time')}</option>
                  </select>
                  <p className="mk-hint" id="evw-who-hint">{t('form.whoCanRegisterHint')}</p>
                </div>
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

          </div>

          <div className="q-col">
            {(isSession || canRepeat) && (
              <section className="q-sec" aria-labelledby="evw-repeat">
                <div className="q-sec-h" id="evw-repeat"><b className="n">4</b> {t('repeat.title')}</div>
                <div className="q-sec-b evw-repeat-body">
                  {isSession ? (
                    <>
                      {repeatLine && <p className="evw-repeat-line"><b>{t('repeat.line', { summary: repeatLine })}</b></p>}
                      {event?.occurs_on && <p className="evw-repeat-line">{t('repeat.sessionOn', { date: formatDay(event.occurs_on, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) })}</p>}
                      {event?.changed_from_schedule && <p className="mk-hint">{t('repeat.changedOwn')}</p>}
                      {!readOnly && baseRepeat && (
                        <>
                          <div>
                            <button type="button" className="btn sec" aria-expanded={editRepeat} disabled={saving}
                              onClick={() => { if (editRepeat) patch({ repeat: baseRepeat }); setEditRepeat(!editRepeat); }}>
                              {editRepeat ? t('repeat.keep') : t('repeat.change')}
                            </button>
                          </div>
                          {editRepeat && (
                            <>
                              <p className="mk-hint">{t('repeat.changeNote')}</p>
                              <RepeatFields repeat={form.repeat} onChange={patchRepeat} date={form.date} disabled={off} showSwitch={false} />
                              <RepeatPreview event={previewEvent} repeat={repeatInput} timezone={timezone} excludeScheduleId={event?.schedule_id} excludeEventId={eventId} />
                            </>
                          )}
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <RepeatFields repeat={form.repeat} onChange={patchRepeat} date={form.date} disabled={off} showSwitch />
                      {form.repeat.on && <RepeatPreview event={previewEvent} repeat={repeatInput} timezone={timezone} excludeEventId={eventId} />}
                    </>
                  )}
                </div>
              </section>
            )}

            <section className="q-sec" aria-labelledby="evw-price">
              <div className="q-sec-h" id="evw-price"><b className="n">5</b> {t('form.price')}</div>
              <div className="q-sec-b">
                <div className="chips" role="group" aria-label={t('form.price')}>
                  <button type="button" className="ch" aria-pressed={form.isFree} disabled={off} onClick={() => patch({ isFree: true })}>{t('form.free')}</button>
                  <button type="button" className="ch" aria-pressed={!form.isFree} disabled={off} onClick={() => patch({ isFree: false, registrationRequired: true })}>{t('form.paid')}</button>
                </div>
                {!form.isFree && (
                  <>
                    <div className="mk-f evw-narrow-field">
                      <label className="mk-l" htmlFor="evw-fee">{t('form.fee')}<span className="evw-req" aria-hidden="true">*</span></label>
                      <CurrencyInput id="evw-fee" value={form.fee} onChange={(c) => patch({ fee: c })} disabled={off} />
                      <p className="mk-hint" id="evw-fee-hint">{t(isSession ? 'form.feeSessionHint' : 'form.feeHint')}</p>
                    </div>
                    <div className="mk-f evw-narrow-field">
                      <label className="mk-l" htmlFor="evw-pay-rule">{t('form.paymentRule')}</label>
                      <select id="evw-pay-rule" value={form.paymentRule} onChange={(e) => patch({ paymentRule: e.target.value as PaymentRule })} disabled={off} aria-describedby="evw-pay-rule-hint">
                        {PAYMENT_RULE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{t(o.label)}</option>)}
                      </select>
                      <p className="mk-hint" id="evw-pay-rule-hint">{t(`form.paymentRuleHint.${form.paymentRule}`)}</p>
                    </div>
                    <div className="mk-f evw-narrow-field">
                      <label className="mk-l" htmlFor="evw-tax">{t('form.tax')}</label>
                      <select id="evw-tax" value={form.taxCategoryId} onChange={(e) => patch({ taxCategoryId: e.target.value })} disabled={off}>
                        <option value="">{t('form.defaultTax')}</option>
                        {taxes.map((tx) => <option key={tx.id} value={tx.id}>{tx.name} ({formatNumber(tx.rate / 100)}%)</option>)}
                      </select>
                    </div>
                  </>
                )}
                {!form.isFree && form.paymentRule !== 'no_card' && <>
                <div className="mk-l evw-sub-l">{t('form.cancelFees')}</div>
                <p className="mk-hint">{t('form.cancelFeesHint')}</p>
                <div className="evw-grid evw-grid2">
                  <div className="mk-f">
                    <label className="mk-l" htmlFor="evw-late-fee">{t('form.lateCancelFee')}</label>
                    <CurrencyInput id="evw-late-fee" value={form.lateFee} onChange={(c) => patch({ lateFee: c })} disabled={off} />
                  </div>
                  <div className="mk-f">
                    <label className="mk-l" htmlFor="evw-late-hours">{t('form.lateCancelHours')}</label>
                    <input id="evw-late-hours" type="number" min={1} max={720} value={form.lateHours} disabled={off || form.lateFee <= 0}
                      onChange={(e) => patch({ lateHours: e.target.value })} />
                  </div>
                </div>
                {form.paymentRule === 'card_required' && (
                  <div className="mk-f evw-narrow-field">
                    <label className="mk-l" htmlFor="evw-noshow-fee">{t('form.noShowFee')}</label>
                    <CurrencyInput id="evw-noshow-fee" value={form.noShowFee} onChange={(c) => patch({ noShowFee: c })} disabled={off} />
                    <p className="mk-hint">{t('form.noShowFeeHint')}</p>
                  </div>
                )}
                </>}
              </div>
            </section>

            <section className="q-sec" aria-labelledby="evw-places">
              <div className="q-sec-h" id="evw-places"><b className="n">6</b> {t('form.placesRegistration')}</div>
              <div className="q-sec-b">
                <div className="evw-grid evw-grid2">
                  <div className="mk-f">
                    <label className="mk-l" htmlFor="evw-capacity">{t('form.capacity')}</label>
                    <input id="evw-capacity" type="number" min={1} max={limit?.capacity} value={form.noLimit ? '' : form.capacity} disabled={off || form.noLimit}
                      onChange={(e) => {
                        // More than the resource holds becomes what it holds, straight away (owner, Dec 2026).
                        const over = !!limit && Math.floor(Number(e.target.value)) > limit.capacity;
                        setCapped(over);
                        patch({ capacity: over && limit ? String(limit.capacity) : e.target.value });
                      }} placeholder={form.noLimit ? t('form.noLimit') : ''} />
                  </div>
                  <label className="evw-check evw-check-end">
                    <input type="checkbox" checked={form.noLimit} disabled={off || !!limit} onChange={(e) => patch({ noLimit: e.target.checked, capacity: e.target.checked ? '' : form.capacity })} />
                    <span>{t('form.noLimit')}</span>
                  </label>
                </div>
                {limit && <p className={capped || overRoom ? 'mk-warn' : 'mk-hint'} role="status">{t(capped ? 'form.roomCapped' : 'form.roomHolds', { name: limit.name, capacity: limit.capacity })}</p>}
                <label className="evw-switch">
                  {/* A paid event always has registration and check-in (owner, Dec 2026). */}
                  <input type="checkbox" role="switch" checked={form.registrationRequired || !form.isFree} disabled={off || !form.isFree} onChange={(e) => patch({ registrationRequired: e.target.checked })} />
                  <span>{t('form.registrationRequired')}<small>{!form.isFree ? t('form.registrationPaid') : form.registrationRequired ? t('form.registrationOn') : t('form.registrationOff')}</small></span>
                </label>
                {usesOffers(form) && (
                  <div className="mk-f evw-narrow-field">
                    <label className="mk-l" htmlFor="evw-offer-hold">{t('form.offerHold')}</label>
                    <input id="evw-offer-hold" type="number" min={1} max={168} value={form.offerHoldHours} disabled={off}
                      onChange={(e) => patch({ offerHoldHours: e.target.value })} aria-describedby="evw-offer-hold-hint" />
                    <p className="mk-hint" id="evw-offer-hold-hint">{t('form.offerHoldHint')}</p>
                  </div>
                )}
                <label className="evw-switch">
                  <input type="checkbox" role="switch" checked={checkIn.value} disabled={off || checkIn.locked} onChange={(e) => patch({ checkInChoice: e.target.checked })} />
                  <span>{t('form.checkInRequired')}{checkIn.locked && <small>{t('form.checkInPaid')}</small>}</span>
                </label>
              </div>
            </section>

          </div>
        </div>

        {saved && <EventPeople event={saved} businessId={businessId} timezone={timezone} canAct={!readOnly} onChanged={() => { void refreshEvent(); }} />}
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
                {event.status === 'draft' && <button type="button" className="btn" disabled={busy} onClick={() => (isSession ? setScopeAsk('publish') : publish('this'))}>{t('window.publish')}</button>}
                {event.status === 'published' && event.registrations_count === 0 && event.waiting === 0 && <button type="button" className="btn sec" disabled={busy} onClick={() => (isSession ? setScopeAsk('unpublish') : void unpublish('this'))}>{t('window.unpublish')}</button>}
                {event.status === 'published' && <button type="button" className="btn sec danger" disabled={busy} onClick={() => (isSession ? setScopeAsk('cancel') : void askCancel('this'))}>{t('window.cancelEvent')}</button>}
                <button type="button" className="btn sec danger" disabled={busy} onClick={() => setConfirmDelete(true)}>{t('window.delete')}</button>
                <span className="q-cdiv" aria-hidden="true" />
              </>
            )}
            {mode === 'edit' && deleted && <><button type="button" className="btn" disabled={busy} onClick={restore}>{t('window.restore')}</button><span className="q-cdiv" aria-hidden="true" /></>}
            <button type="button" className="btn ghost" onClick={() => confirmLeave(() => navigate(back))}>{t('window.close')}</button>
            {!readOnly && <button type="button" className="btn" disabled={saving || (mode === 'edit' && !dirty)} onClick={startSave}>{saving ? t('window.saving') : mode === 'new' ? t('window.createEvent') : t('window.saveChanges')}</button>}
          </div>
        </div>
      </div>

      <ConfirmDialog open={!!cancelPreview} onClose={() => setCancelPreview(null)} onConfirm={confirmCancel}
        title={t('cancel.title')} message={cancelPreview ? cancelText(cancelPreview) : ''} confirmLabel={t('window.cancelEvent')} cancelLabel={t('cancel.keep')} />
      <ConfirmDialog open={confirmDelete} onClose={() => setConfirmDelete(false)} onConfirm={doDelete}
        title={isSession ? t('window.deleteSessionTitle') : t('window.deleteTitle')}
        message={isSession ? t('window.deleteSessionMessage', { date: event?.occurs_on ? formatDay(event.occurs_on, { weekday: 'long', day: 'numeric', month: 'long' }) : '' }) : t('window.deleteMessage')} confirmLabel={t('window.delete')} cancelLabel={t('cancel.keep')} />
      {changeNotice && event && <ChangeNotice event={event} notice={changeNotice} timezone={timezone} onClose={() => setChangeNotice(null)} />}
      {scopeAsk && (
        <ScopeDialog
          title={scopeAsk === 'save' ? t('window.saveChanges') : scopeAsk === 'publish' ? t('window.publish') : scopeAsk === 'unpublish' ? t('window.unpublish') : t('window.cancelEvent')}
          confirmLabel={scopeAsk === 'save' ? t('window.saveChanges') : scopeAsk === 'publish' ? t('window.publish') : scopeAsk === 'unpublish' ? t('window.unpublish') : t('scope.next')}
          laterOnly={scopeAsk === 'save' && repeatEdited} onClose={() => setScopeAsk(null)} onConfirm={chosen} />
      )}
      {sessionNotice.length > 0 && event && <SessionsNotice event={event} changes={sessionNotice} timezone={timezone} onClose={() => setSessionNotice([])} />}
    </div>
  );
}
