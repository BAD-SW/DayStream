import { DateInput } from '../design-system/components/forms/DateInput';
import { QuarterTimeInput } from '../design-system/components/forms/QuarterTimeInput';
import { askConfirm } from '../design-system/components/feedback/dialogs';
import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '../design-system/components/actions/Button';
import { Badge } from '../design-system/components/data/Badge';
import { Alert } from '../design-system/components/feedback/Alert';
import { TabBar } from '../design-system/components/navigation/TabBar';
import { StickyPageTop } from '../design-system/components/layout/StickyPageTop';
import { DraftSectionsProvider, DraftTab, useDraftSections, useDraft, useDraftList, fieldMark, checkMark, draftBox, UnsavedTag, RowTag } from '../components/unsaved/DraftSections';
import { LeaveGuard, useGuardedNavigate } from '../components/unsaved/LeaveGuard';
import { SaveChanges } from '../components/unsaved/SaveChanges';
import * as resourcesApi from '../api/resources';
import type { Resource } from '../api/resources';
import { formatDateOnly } from '../utils/date';
import { formatDay, formatClock } from '../utils/format';
import { weekdayOrder } from '../utils/displayFormats';

/** A day name (0 = Sunday) in the language shown. */
const weekdayName = (i: number, width: 'long' | 'short' = 'long') => formatDay(new Date(2024, 0, 7 + i), { weekday: width });

type Tab = 'details' | 'schedule' | 'maintenance';

// One Save for the resource (David, 2026-11-02, as in Settings, Events and People): details,
// operating hours and maintenance windows wait for Save changes; Deactivate acts straight away.
export function ResourceDetail() {
  return (
    <DraftSectionsProvider>
      <ResourceDetailPage />
    </DraftSectionsProvider>
  );
}

function ResourceDetailPage() {
  const { t } = useTranslation('setup');
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const guardedNavigate = useGuardedNavigate();
  const businessId = localStorage.getItem('business_id') || '';
  const [resource, setResource] = useState<Resource | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>('details');
  const [loading, setLoading] = useState(true);
  const { dirtySections } = useDraftSections();

  useEffect(() => {
    if (!id) return;
    resourcesApi.getResource(id, businessId).then(setResource).catch(() => navigate('/business?tab=resources')).finally(() => setLoading(false));
  }, [id, navigate, businessId]);

  if (loading) return <div style={styles.loading}>{t('common:loading')}</div>;
  if (!resource) return <div style={styles.loading}>{t('resourceDetail.notFound')}</div>;

  const tabs: { key: Tab; label: string }[] = [
    { key: 'details', label: t('resourceDetail.tabDetails') },
    { key: 'schedule', label: t('resourceDetail.tabSchedule') },
    { key: 'maintenance', label: t('resourceDetail.tabMaintenance') },
  ];

  return (
    <div style={styles.page}>
      <LeaveGuard when={dirtySections.length > 0} />
      <StickyPageTop>
        <button style={styles.back} onClick={() => guardedNavigate('/business?tab=resources')}>{t('create.back', { ns: 'staff' })}</button>
        <div style={styles.headerRow}>
          <div>
            <h1 style={styles.title}>{resource.name}</h1>
            <span style={styles.subtitle}>{resource.category ? t(`resources.category_${resource.category}`, { defaultValue: resource.category.charAt(0).toUpperCase() + resource.category.slice(1) }) : ''}{resource.type_name ? ` · ${resource.type_name}` : ''}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <SaveChanges />
            <Badge variant={resource.status === 'active' ? 'success' : resource.status === 'maintenance' ? 'warning' : 'neutral'}>{t(`resources.status_${resource.status}`, { defaultValue: resource.status })}</Badge>
          </div>
        </div>
        <TabBar aria-label={t('resourceDetail.sections')} tabs={tabs.map((tab) => ({ ...tab, changed: dirtySections.some((s) => s.tab === tab.key) }))} active={activeTab} onChange={setActiveTab} />
      </StickyPageTop>

      {/* Tabs with drafts stay mounted, so their edits survive switching tabs. */}
      <div style={{ marginTop: 'var(--space-lg)' }}>
        <div hidden={activeTab !== 'details'}><DraftTab tab="details"><DetailsTab resource={resource} businessId={businessId} onUpdate={setResource} /></DraftTab></div>
        <div hidden={activeTab !== 'schedule'}><DraftTab tab="schedule"><ScheduleTab resourceId={resource.id} /></DraftTab></div>
        <div hidden={activeTab !== 'maintenance'}><DraftTab tab="maintenance"><MaintenanceTab resourceId={resource.id} /></DraftTab></div>
      </div>
    </div>
  );
}

// --- Details Tab (Editable; saved with the page's Save changes) ---

function DetailsTab({ resource, businessId, onUpdate }: { resource: Resource; businessId: string; onUpdate: (r: Resource) => void }) {
  const { t } = useTranslation('setup');
  const fromResource = (r: Resource) => ({
    name: r.name,
    description: r.description || '',
    category: r.category || '',
    capacity: r.capacity,
    buffer_minutes: r.buffer_minutes,
    is_24_7: r.is_24_7,
  });
  const draft = useDraft('resource-details', t('resourceDetail.draftDetails'), fromResource(resource), async (form) => {
    const updated = await resourcesApi.updateResource(resource.id, form, businessId);
    onUpdate(updated);
    return fromResource(updated);
  });
  const form = draft.value;
  const setForm = draft.setValue;
  const mark = (key: keyof typeof form) => fieldMark(draft.changed((v) => v[key]));
  const [error, setError] = useState('');

  const handleDeactivate = async () => {
    if (!(await askConfirm({ message: t('resourceDetail.confirmDeactivate'), confirmLabel: t('common:action.deactivate'), destructive: true }))) return;
    setError('');
    try {
      const updated = await resourcesApi.deactivateResource(resource.id, businessId);
      onUpdate(updated);
    } catch (err: any) { setError(err.response?.data?.error || t('resourceDetail.errDeactivate')); }
  };

  return (
    <>
      {error && <Alert variant="error">{error}</Alert>}
      <div style={{ ...styles.card, ...draftBox(draft.dirty) }}>
        <h3 style={styles.cardTitle}>{t('resourceDetail.infoTitle')}<UnsavedTag dirty={draft.dirty} /></h3>
        <div style={styles.formGrid}>
          <div style={styles.formGroup}>
            <label style={styles.label}>{t('resourceCreate.name')}</label>
            <input style={{ ...styles.input, ...mark('name') }} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div style={styles.formGroup}>
            <label style={styles.label}>{t('resources.category')}</label>
            <select style={{ ...styles.input, ...mark('category') }} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              <option value="">{t('resourceCreate.select')}</option>
              <option value="room">{t('resources.category_room')}</option>
              <option value="equipment">{t('resources.category_equipment')}</option>
              <option value="facility">{t('resources.category_facility')}</option>
            </select>
          </div>
          <div style={styles.formGroup}>
            <label style={styles.label}>{t('resources.capacity')}</label>
            <input style={{ ...styles.input, ...mark('capacity') }} type="number" min={1} value={form.capacity} onChange={(e) => setForm({ ...form, capacity: Number(e.target.value) })} />
            <span style={styles.helper}>{form.capacity > 1 ? t('resourceDetail.capacityConcurrent') : t('resourceDetail.capacityExclusive')}</span>
          </div>
          <div style={styles.formGroup}>
            <label style={styles.label}>{t('resourceCreate.buffer')}</label>
            <input style={{ ...styles.input, ...mark('buffer_minutes') }} type="number" min={0} value={form.buffer_minutes} onChange={(e) => setForm({ ...form, buffer_minutes: Number(e.target.value) })} />
            <span style={styles.helper}>{t('resourceDetail.bufferHelp')}</span>
          </div>
          <div style={styles.formGroup}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: 'var(--font-size-sm)', fontWeight: 500, color: 'var(--color-text)', cursor: 'pointer', paddingTop: '20px' }}>
              <input type="checkbox" checked={form.is_24_7} onChange={(e) => setForm({ ...form, is_24_7: e.target.checked })} style={{ width: '16px', height: '16px', ...checkMark(draft.changed((v) => v.is_24_7)) }} />
              {t('resourceDetail.available247')}
            </label>
          </div>
          <div style={{ ...styles.formGroup, gridColumn: '1 / -1' }}>
            <label style={styles.label}>{t('resourceCreate.description')}</label>
            <textarea style={{ ...styles.input, minHeight: '80px', resize: 'vertical', ...mark('description') }} value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder={t('resourceDetail.descriptionPlaceholder')} />
          </div>
        </div>
      </div>

      {resource.status === 'active' && (
        <div style={{ marginTop: 'var(--space-lg)' }}>
          <Button variant="destructive" onClick={handleDeactivate}>{t('resourceDetail.deactivate')}</Button>
        </div>
      )}
    </>
  );
}

// --- Schedule Tab (saved with the page's Save changes) ---

const scheduleData = (s: any) => ({
  name: s.name, effective_from: s.effective_from ? String(s.effective_from).split('T')[0] : null,
  effective_to: s.effective_to ? String(s.effective_to).split('T')[0] : null,
  slots: (s.slots || []).map((sl: any) => ({ day_of_week: sl.day_of_week, start_time: sl.start_time.slice(0, 5), end_time: sl.end_time.slice(0, 5) })),
});

function ScheduleTab({ resourceId }: { resourceId: string }) {
  const { t } = useTranslation('setup');
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const list = useDraftList<any>('resource-schedules', t('resourceDetail.draftSchedules'), {
    create: (s) => resourcesApi.createSchedule(resourceId, scheduleData(s)),
    update: (s) => resourcesApi.updateSchedule(resourceId, s.id, scheduleData(s)),
    remove: (s) => resourcesApi.deleteSchedule(resourceId, s.id).then(() => undefined),
  });

  const dayNames = Array.from({ length: 7 }, (_, i) => weekdayName(i));

  const emptySlots = () => dayNames.map((_, i) => ({ day_of_week: i, start_time: '09:00', end_time: '17:00', enabled: i >= 1 && i <= 6 }));
  const [formName, setFormName] = useState(t('resourceDetail.defaultScheduleName'));
  const [formFrom, setFormFrom] = useState('');
  const [formTo, setFormTo] = useState('');
  const [formSlots, setFormSlots] = useState(emptySlots());

  const fetchSchedules = useCallback(async () => {
    setLoading(true);
    resourcesApi.getSchedules(resourceId).then(list.load).finally(() => setLoading(false));
  }, [resourceId, list.load]);

  useEffect(() => { fetchSchedules(); }, [fetchSchedules]);

  const openAdd = () => {
    setEditingKey(null);
    setFormName(t('resourceDetail.defaultScheduleName'));
    setFormFrom('');
    setFormTo('');
    setFormSlots(emptySlots());
    setShowForm(true);
  };

  const openEdit = (key: string, schedule: any) => {
    setEditingKey(key);
    setFormName(schedule.name || t('resourceDetail.defaultScheduleName'));
    setFormFrom(schedule.effective_from ? schedule.effective_from.split('T')[0] : '');
    setFormTo(schedule.effective_to ? schedule.effective_to.split('T')[0] : '');
    const slots = emptySlots().map(s => {
      const existing = (schedule.slots || []).find((sl: any) => sl.day_of_week === s.day_of_week);
      if (existing) return { ...s, start_time: existing.start_time.slice(0, 5), end_time: existing.end_time.slice(0, 5), enabled: true };
      return { ...s, enabled: false };
    });
    setFormSlots(slots);
    setShowForm(true);
  };

  const handleDone = () => {
    const activeSlots = formSlots.filter(s => s.enabled).map(s => ({ day_of_week: s.day_of_week, start_time: s.start_time, end_time: s.end_time }));
    const data = { name: formName, effective_from: formFrom || null, effective_to: formTo || null, slots: activeSlots };
    if (editingKey) list.edit(editingKey, data);
    else list.add(data);
    setShowForm(false);
  };

  const updateSlot = (dayOfWeek: number, field: string, value: any) => {
    setFormSlots(formSlots.map(s => s.day_of_week === dayOfWeek ? { ...s, [field]: value } : s));
  };

  if (loading) return <div style={styles.loading}>{t('common:loading')}</div>;

  return (
    <div style={draftBox(list.dirty)}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-md)' }}>
        <h3 style={{ ...styles.cardTitle, margin: 0 }}>{t('resourceDetail.scheduleTitle')}<UnsavedTag dirty={list.dirty} /></h3>
        <Button variant="secondary" size="sm" onClick={openAdd}>{t('resourceDetail.addSchedule')}</Button>
      </div>

      {showForm && (
        <div style={styles.card}>
          <h4 style={{ ...styles.cardTitle, fontSize: 'var(--font-size-base)' }}>{editingKey ? t('resourceDetail.editSchedule') : t('resourceDetail.addSchedule')}</h4>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 'var(--space-md)', marginBottom: 'var(--space-md)' }}>
            <div style={styles.formGroup}><label style={styles.label}>{t('resourceDetail.scheduleName')}</label><input style={styles.input} value={formName} onChange={(e) => setFormName(e.target.value)} /></div>
            <div style={styles.formGroup}><label style={styles.label}>{t('resourceDetail.effectiveFrom')}</label><DateInput style={styles.input} value={formFrom} onChange={(v) => setFormFrom(v)} /></div>
            <div style={styles.formGroup}><label style={styles.label}>{t('resourceDetail.effectiveTo')}</label><DateInput style={styles.input} value={formTo} onChange={(v) => setFormTo(v)} /></div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: 'var(--space-md)' }}>
            {weekdayOrder().map((dow) => formSlots.find((sl) => sl.day_of_week === dow)).filter((sl): sl is (typeof formSlots)[number] => !!sl).map((slot) => (
              <div key={slot.day_of_week} style={{ display: 'grid', gridTemplateColumns: '120px 40px 1fr 1fr', gap: '8px', alignItems: 'center' }}>
                <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text)', fontWeight: 500 }}>{dayNames[slot.day_of_week]}</span>
                <input type="checkbox" checked={slot.enabled} onChange={(e) => updateSlot(slot.day_of_week, 'enabled', e.target.checked)} style={{ width: '16px', height: '16px' }} />
                {slot.enabled ? (
                  <>
                    <QuarterTimeInput aria-label={t('resourceDetail.startTime')} style={styles.input} value={slot.start_time} onChange={(v) => updateSlot(slot.day_of_week, 'start_time', v)} />
                    <QuarterTimeInput aria-label={t('resourceDetail.endTime')} style={styles.input} value={slot.end_time} onChange={(v) => updateSlot(slot.day_of_week, 'end_time', v)} />
                  </>
                ) : (
                  <span style={{ gridColumn: 'span 2', fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)' }}>{t('locationDetail.closed')}</span>
                )}
              </div>
            ))}
          </div>
          <p style={{ ...styles.emptyText, marginBottom: 'var(--space-sm)' }}>{t('locationDetail.savedWithPage')}</p>
          <div style={{ display: 'flex', gap: '8px' }}>
            <Button size="sm" onClick={handleDone}>{editingKey ? t('locationDetail.done') : t('common:create')}</Button>
            <Button variant="secondary" size="sm" onClick={() => setShowForm(false)}>{t('common:cancel')}</Button>
          </div>
        </div>
      )}

      {list.rows.length === 0 && !showForm && (
        <p style={styles.emptyText}>{t('resourceDetail.noSchedules')}</p>
      )}

      {list.rows.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {list.rows.map((r) => {
            const s = r.item;
            const edited = !r.isNew && !r.deleted && list.changed(r, scheduleData);
            return (
              <div key={r.key} style={{ ...styles.card, opacity: r.deleted ? 0.6 : 1, ...(edited ? fieldMark(true) : {}) }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <div style={{ textDecoration: r.deleted ? 'line-through' : 'none' }}>
                    <strong style={{ color: 'var(--color-text)' }}>{s.name}</strong>
                    {(s.effective_from || s.effective_to) && (
                      <span style={{ marginLeft: '8px', fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)' }}>
                        {s.effective_from ? formatDateOnly(s.effective_from) : t('resourceDetail.start')} → {s.effective_to ? formatDateOnly(s.effective_to) : t('resourceDetail.ongoing')}
                      </span>
                    )}
                    {r.isNew && <> <RowTag>{t('locationDetail.rowNew')}</RowTag></>}
                    {edited && <> <RowTag>{t('locationDetail.rowChanged')}</RowTag></>}
                    {r.deleted && <> <RowTag>{t('locationDetail.rowDeleted')}</RowTag></>}
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    {r.deleted ? <Button size="sm" variant="ghost" onClick={() => list.undo(r.key)}>{t('locationDetail.undo')}</Button> : <>
                      <button style={styles.iconBtn} onClick={() => openEdit(r.key, s)} title={t('common:edit')}>✏️</button>
                      <button style={styles.iconBtn} onClick={() => list.remove(r.key)} title={t('common:delete')}>🗑️</button>
                    </>}
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {weekdayOrder().map((i) => {
                    const dayLabel = dayNames[i];
                    const slot = (s.slots || []).find((sl: any) => sl.day_of_week === i);
                    return (
                      <div key={i} style={{ display: 'grid', gridTemplateColumns: '100px 1fr', gap: '8px', fontSize: 'var(--font-size-sm)' }}>
                        <span style={{ color: 'var(--color-text-secondary)', fontWeight: 500 }}>{dayLabel}</span>
                        <span style={{ color: slot ? 'var(--color-text)' : 'var(--color-text-secondary)' }}>
                          {slot ? `${formatClock(slot.start_time)} – ${formatClock(slot.end_time)}` : t('locationDetail.closed')}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// --- Maintenance Tab (saved with the page's Save changes) ---

function MaintenanceTab({ resourceId }: { resourceId: string }) {
  const { t } = useTranslation('setup');
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ maintenance_type: 'weekly', day_of_week: '1', start_time: '06:00', end_time: '07:00', description: '' });
  const list = useDraftList<any>('resource-maintenance', t('resourceDetail.draftMaintenance'), {
    create: (m) => resourcesApi.createMaintenance(resourceId, {
      // Stored as a recurring window: on its weekday, or every day without one (D-81).
      maintenance_type: 'recurring',
      day_of_week: m.day_of_week ?? undefined,
      start_time: m.start_time,
      end_time: m.end_time,
      description: m.description || undefined,
    }),
    remove: (m) => resourcesApi.deleteMaintenance(resourceId, m.id).then(() => undefined),
  });

  const fetchMaintenance = useCallback(async () => {
    setLoading(true);
    resourcesApi.getMaintenance(resourceId).then(list.load).finally(() => setLoading(false));
  }, [resourceId, list.load]);

  useEffect(() => { fetchMaintenance(); }, [fetchMaintenance]);

  const handleAdd = () => {
    list.add({
      maintenance_type: 'recurring',
      day_of_week: form.maintenance_type === 'weekly' ? Number(form.day_of_week) : null,
      start_time: form.start_time,
      end_time: form.end_time,
      description: form.description || null,
    });
    setShowForm(false);
    setForm({ maintenance_type: 'weekly', day_of_week: '1', start_time: '06:00', end_time: '07:00', description: '' });
  };

  const dayLabels = Array.from({ length: 7 }, (_, i) => weekdayName(i, 'short'));

  if (loading) return <div style={styles.loading}>{t('common:loading')}</div>;

  return (
    <>
      <div style={{ ...styles.card, ...draftBox(list.dirty) }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-md)' }}>
          <h3 style={{ ...styles.cardTitle, margin: 0 }}>{t('resourceDetail.maintenanceTitle')}<UnsavedTag dirty={list.dirty} /></h3>
          <Button variant="secondary" size="sm" onClick={() => setShowForm(true)}>{t('resourceDetail.addMaintenance')}</Button>
        </div>

        {showForm && (
          <div style={{ ...styles.card, background: 'var(--color-background)', marginBottom: 'var(--space-md)' }}>
            <div style={styles.formGrid}>
              <div style={styles.formGroup}>
                <label style={styles.label}>{t('resourceDetail.type')}</label>
                <select style={styles.input} value={form.maintenance_type} onChange={(e) => setForm({ ...form, maintenance_type: e.target.value })}>
                  <option value="weekly">{t('resourceDetail.weekly')}</option>
                  <option value="daily">{t('resourceDetail.daily')}</option>
                </select>
              </div>
              {form.maintenance_type === 'weekly' && (
                <div style={styles.formGroup}>
                  <label style={styles.label}>{t('resourceDetail.dayOfWeek')}</label>
                  <select style={styles.input} value={form.day_of_week} onChange={(e) => setForm({ ...form, day_of_week: e.target.value })}>
                    {weekdayOrder().map((i) => [dayLabels[i], i] as const).map(([d, i]) => <option key={i} value={String(i)}>{d}</option>)}
                  </select>
                </div>
              )}
              <div style={styles.formGroup}>
                <label style={styles.label}>{t('resourceDetail.startTime')}</label>
                <QuarterTimeInput aria-label={t('resourceDetail.startTime')} style={styles.input} value={form.start_time} onChange={(v) => setForm({ ...form, start_time: v })} />
              </div>
              <div style={styles.formGroup}>
                <label style={styles.label}>{t('resourceDetail.endTime')}</label>
                <QuarterTimeInput aria-label={t('resourceDetail.endTime')} style={styles.input} value={form.end_time} onChange={(v) => setForm({ ...form, end_time: v })} />
              </div>
              <div style={{ ...styles.formGroup, gridColumn: '1 / -1' }}>
                <label style={styles.label}>{t('resourceCreate.description')}</label>
                <input style={styles.input} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder={t('resourceDetail.maintenancePlaceholder')} />
              </div>
            </div>
            <p style={{ ...styles.emptyText, marginTop: 'var(--space-sm)' }}>{t('locationDetail.savedWithPage')}</p>
            <div style={{ display: 'flex', gap: '8px', marginTop: 'var(--space-md)' }}>
              <Button size="sm" onClick={handleAdd}>{t('locationDetail.add')}</Button>
              <Button variant="secondary" size="sm" onClick={() => setShowForm(false)}>{t('common:cancel')}</Button>
            </div>
          </div>
        )}

        {list.rows.length === 0 && !showForm && <p style={styles.emptyText}>{t('resourceDetail.noMaintenance')}</p>}
        {list.rows.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {list.rows.map((row) => {
              const r = row.item;
              return (
                <div key={row.key} style={{ ...styles.listItem, opacity: row.deleted ? 0.6 : 1 }}>
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', textDecoration: row.deleted ? 'line-through' : 'none' }}>
                    <Badge variant="neutral">{r.maintenance_type === 'one_time' ? formatDateOnly(r.specific_date) : r.day_of_week != null ? dayLabels[r.day_of_week] : t('resourceDetail.daily')}</Badge>
                    <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text)' }}>{formatClock(r.start_time)}–{formatClock(r.end_time)}</span>
                    {r.description && <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>— {r.description}</span>}
                    {row.isNew && <RowTag>{t('locationDetail.rowNew')}</RowTag>}
                    {row.deleted && <RowTag>{t('locationDetail.rowDeleted')}</RowTag>}
                  </div>
                  {row.deleted ? <Button size="sm" variant="ghost" onClick={() => list.undo(row.key)}>{t('locationDetail.undo')}</Button>
                    : <button style={styles.iconBtn} onClick={() => list.remove(row.key)} title={t('locationDetail.remove')}>🗑️</button>}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}



// --- Styles ---

const styles: Record<string, React.CSSProperties> = {
  page: { padding: 'var(--space-lg)', maxWidth: '900px', margin: '0 auto' },
  loading: { padding: 'var(--space-2xl)', textAlign: 'center', color: 'var(--color-text-secondary)' },
  back: { background: 'none', border: 'none', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 'var(--font-size-sm)', padding: 0, marginBottom: 'var(--space-md)', fontFamily: 'var(--font-family)' },
  headerRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-lg)' },
  title: { margin: 0, fontSize: 'var(--page-title-size)', fontWeight: 'var(--page-title-weight)' as any, color: 'var(--color-text)' },
  subtitle: { fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', marginTop: '4px' },
  tabBar: { display: 'flex', gap: '0', borderBottom: '1px solid var(--color-border)', marginBottom: 'var(--space-lg)' },
  card: { background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', padding: 'var(--space-lg)', marginBottom: 'var(--space-md)' },
  cardTitle: { margin: '0 0 var(--space-md) 0', fontSize: 'var(--font-size-md)', fontWeight: 'var(--font-weight-semibold)' as any, color: 'var(--color-text)' },
  formGrid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-md)' },
  formGroup: { display: 'flex', flexDirection: 'column' as const, gap: '4px' },
  label: { fontSize: 'var(--font-size-xs)', fontWeight: 'var(--font-weight-medium)' as any, color: 'var(--color-text-secondary)' },
  input: { background: 'var(--color-background)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '10px 12px', color: 'var(--color-text)', fontFamily: 'var(--font-family)', fontSize: 'var(--font-size-sm)', width: '100%', boxSizing: 'border-box' as const },
  helper: { fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)', marginTop: '2px' },
  saveBar: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 'var(--space-sm) var(--space-md)', background: 'var(--color-surface)', border: '1px solid var(--color-primary)', borderRadius: 'var(--radius-md)', marginBottom: 'var(--space-md)' },
  listItem: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-background)' },
  emptyText: { color: 'var(--color-text-muted)', fontSize: 'var(--font-size-sm)', margin: 0 },
  iconBtn: { background: 'none', border: 'none', cursor: 'pointer', fontSize: 'var(--font-size-base)', padding: '4px' },
};
