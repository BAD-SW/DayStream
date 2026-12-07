import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '../../design-system/components/feedback/Modal';
import { Button } from '../../design-system/components/actions/Button';
import { Badge } from '../../design-system/components/data/Badge';
import { SearchInput } from '../../design-system/components/actions/SearchInput';
import { Switch } from '../../design-system/components/forms/Switch';
import { askConfirm, showMessage } from '../../design-system/components/feedback/dialogs';
import * as modulesApi from '../../api/modules';
import type { ApplyResult, ApplyRow, ModuleDef } from '../../api/modules';
import { useModules } from '../../context/ModulesContext';
import { errorText } from '../events/eventHelpers';
import './ModulesUI.css';

/**
 * The screens of modules per business (spec 51, gap 20; design 20.5): the platform with Apply (tenants), a tenant's
 * Features tab, the tenant's Features with Apply (businesses), a business's Features tab, and the business's own.
 */

/** Main menu items first, then the Offerings tabs under their heading. */
function ModuleGroups<T extends ModuleDef>({ modules, row }: { modules: T[]; row: (m: T) => React.ReactNode }) {
  const { t } = useTranslation('settings');
  const main = modules.filter((m) => !m.parent_key);
  const offerings = modules.filter((m) => m.parent_key === 'offerings');
  return (
    <div className="mods">
      {main.length > 0 && <div className="mods-group">{t('modules.mainMenu')}</div>}
      {main.map((m) => <div key={m.key} className="mods-row">{row(m)}</div>)}
      {offerings.length > 0 && <div className="mods-group">{t('modules.offerings')}</div>}
      {offerings.map((m) => <div key={m.key} className="mods-row mods-row--sub">{row(m)}</div>)}
    </div>
  );
}

function ModuleName({ m }: { m: ModuleDef }) {
  const { t } = useTranslation('settings');
  return (
    <div className="mods-name">
      <b>{t(`modules.name.${m.key}`, { defaultValue: m.label })}</b>
      <small>{t(`modules.about.${m.key}`, { defaultValue: m.description || '' })}</small>
    </div>
  );
}

const say = (err: unknown, fallback: string) => showMessage({ message: errorText(err, fallback), tone: 'error' });

// ── The Apply list ───────────────────────────────────────────────────────────

/**
 * Give a module to many tenants or businesses at once: ticked where it is given; search; a status filter (and a place
 * filter for tenants); Select all and Unselect all for the rows shown; Save asks "on for N, off for M?" first, then makes
 * the list exactly what is ticked.
 */
export function ApplyModal({ module, kind, load, save, onClose, onSaved }: {
  module: ModuleDef;
  kind: 'tenants' | 'businesses';
  load: () => Promise<ApplyRow[]>;
  save: (ids: string[]) => Promise<ApplyResult>;
  onClose: () => void;
  onSaved: (result: ApplyResult) => void;
}) {
  const { t } = useTranslation('settings');
  const [rows, setRows] = useState<ApplyRow[] | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    load().then((r) => { setRows(r); setTicked(new Set(r.filter((x) => x.has).map((x) => x.id))); })
      .catch((err: unknown) => { void say(err, t('modules.loadFailed')); onClose(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const statuses = useMemo(() => Array.from(new Set((rows || []).map((r) => r.status))).sort(), [rows]);
  const shown = (rows || []).filter((r) => {
    const text = `${r.name} ${r.slug} ${r.territory_address || ''} ${r.timezone || ''}`.toLowerCase();
    return (!search || text.includes(search.toLowerCase())) && (!status || r.status === status);
  });
  const on = (rows || []).filter((r) => !r.has && ticked.has(r.id)).length;
  const off = (rows || []).filter((r) => r.has && !ticked.has(r.id)).length;
  const toggle = (id: string) => setTicked((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const all = (pick: boolean) => setTicked((prev) => { const next = new Set(prev); for (const r of shown) { if (pick) next.add(r.id); else next.delete(r.id); } return next; });

  const submit = async () => {
    if (on === 0 && off === 0) { onClose(); return; }
    const ok = await askConfirm({
      title: t('modules.apply.confirmTitle', { module: t(`modules.name.${module.key}`, { defaultValue: module.label }) }),
      message: t(`modules.apply.confirm.${kind}`, { on, off }),
      confirmLabel: t('modules.apply.save'),
    });
    if (!ok) return;
    setBusy(true);
    try { onSaved(await save(Array.from(ticked))); onClose(); }
    catch (err: unknown) { void say(err, t('modules.saveFailed')); }
    finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} size="lg"
      title={t(`modules.apply.title.${kind}`, { module: t(`modules.name.${module.key}`, { defaultValue: module.label }) })}
      footer={<>
        <span className="mods-summary">{t('modules.apply.summary', { on, off })}</span>
        <Button variant="ghost" onClick={onClose}>{t('modules.apply.cancel')}</Button>
        <Button onClick={() => { void submit(); }} loading={busy} disabled={!rows}>{t('modules.apply.save')}</Button>
      </>}>
      {!rows ? <p>{t('modules.loading')}</p> : (
        <>
          <div className="mods-filters">
            <SearchInput value={search} onChange={setSearch} placeholder={t(`modules.apply.search.${kind}`)} />
            <select aria-label={t('modules.apply.status')} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">{t('modules.apply.allStatuses')}</option>
              {statuses.map((s) => <option key={s} value={s}>{t(`modules.status.${s}`, { defaultValue: s })}</option>)}
            </select>
            <Button size="sm" variant="secondary" onClick={() => all(true)}>{t('modules.apply.selectAll')}</Button>
            <Button size="sm" variant="secondary" onClick={() => all(false)}>{t('modules.apply.unselectAll')}</Button>
          </div>
          <p className="mods-hint">{t('modules.apply.shown', { shown: shown.length, total: rows.length, ticked: ticked.size })}</p>
          <div className="mods-list" role="group" aria-label={t(`modules.apply.title.${kind}`, { module: module.label })}>
            {shown.length === 0 ? <p className="mods-hint">{t('modules.apply.none')}</p> : shown.map((r) => (
              <label key={r.id} className="mods-pick">
                <input type="checkbox" checked={ticked.has(r.id)} onChange={() => toggle(r.id)} />
                <span className="mods-pick-name">{r.name}</span>
                <span className="mods-pick-meta">{[r.territory_address, r.slug].filter(Boolean).join(' · ')}</span>
                {r.status !== 'active' && <Badge variant="neutral">{t(`modules.status.${r.status}`, { defaultValue: r.status })}</Badge>}
              </label>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

// ── Platform (Configuration > Feature Flags) ─────────────────────────────────

export function PlatformModulesPanel() {
  const { t } = useTranslation('settings');
  const [mods, setMods] = useState<modulesApi.PlatformModule[] | null>(null);
  const [apply, setApply] = useState<ModuleDef | null>(null);
  const load = useCallback(() => modulesApi.getPlatformModules().then(setMods).catch(() => setMods([])), []);
  useEffect(() => { void load(); }, [load]);
  const { reload } = useModules();

  const setPlatform = async (m: ModuleDef, enabled: boolean) => {
    if (!enabled && !(await askConfirm({ message: t('modules.platform.offConfirm', { module: m.label }), confirmLabel: t('modules.platform.switchOff'), destructive: true }))) return;
    try { await modulesApi.setPlatformModule(m.key, enabled); await load(); reload(); }
    catch (err: unknown) { void say(err, t('modules.saveFailed')); }
  };

  if (!mods) return <p>{t('modules.loading')}</p>;
  return (
    <section className="mods-panel">
      <h3>{t('modules.platform.title')}</h3>
      <p className="mods-hint">{t('modules.platform.help')}</p>
      <ModuleGroups modules={mods} row={(m) => (
        <>
          <ModuleName m={m} />
          <span className="mods-count">{t('modules.tenantsCount', { count: m.tenants })}</span>
          <Switch name={m.key} label={m.enabled ? t('modules.on') : t('modules.off')} checked={m.enabled} onChange={(v) => { void setPlatform(m, v); }} />
          <Button size="sm" variant="secondary" disabled={!m.enabled} onClick={() => setApply(m)}>{t('modules.apply.button')}</Button>
        </>
      )} />
      {apply && (
        <ApplyModal module={apply} kind="tenants" onClose={() => setApply(null)}
          load={async () => (await modulesApi.getModuleTenants(apply.key)).tenants}
          save={(ids) => modulesApi.setModuleTenants(apply.key, ids)}
          onSaved={(r) => { void load(); reload(); void showMessage({ message: t('modules.apply.done.tenants', { on: r.on, off: r.off }), tone: 'success' }); }} />
      )}
    </section>
  );
}

// ── One tenant (the tenant's window, Features tab) ───────────────────────────

export function TenantModulesTab({ tenantId }: { tenantId: string }) {
  const { t } = useTranslation('settings');
  const [mods, setMods] = useState<modulesApi.TenantModule[] | null>(null);
  const load = useCallback(() => modulesApi.getTenantModules(tenantId).then(setMods).catch(() => setMods([])), [tenantId]);
  useEffect(() => { void load(); }, [load]);
  const { reload } = useModules();
  const set = async (m: ModuleDef, has: boolean) => {
    try { await modulesApi.setTenantModule(tenantId, m.key, has); await load(); reload(); }
    catch (err: unknown) { void say(err, t('modules.saveFailed')); }
  };
  if (!mods) return <p>{t('modules.loading')}</p>;
  return (
    <section className="mods-panel">
      <p className="mods-hint">{t('modules.tenant.help')}</p>
      <ModuleGroups modules={mods} row={(m) => (
        <>
          <ModuleName m={m} />
          {m.enabled
            ? <span className="mods-count">{t('modules.businessesCount', { count: m.businesses })}</span>
            : <span className="mods-count mods-off">{t('modules.offForPlatform')}</span>}
          <Switch name={m.key} label={m.has && m.enabled ? t('modules.given') : t('modules.notGiven')} checked={m.has && m.enabled}
            disabled={!m.enabled} onChange={(v) => { void set(m, v); }} />
        </>
      )} />
    </section>
  );
}

// ── The tenant (Tenant Settings > Features) ──────────────────────────────────

export function OrganisationModulesPanel() {
  const { t } = useTranslation('settings');
  const [mods, setMods] = useState<modulesApi.TenantModule[] | null>(null);
  const [apply, setApply] = useState<ModuleDef | null>(null);
  const load = useCallback(() => modulesApi.getOrganisationModules().then(setMods).catch(() => setMods([])), []);
  useEffect(() => { void load(); }, [load]);
  const { reload } = useModules();
  if (!mods) return <p>{t('modules.loading')}</p>;
  return (
    <section className="mods-panel">
      <h3>{t('modules.organisation.title')}</h3>
      <p className="mods-hint">{t('modules.organisation.help')}</p>
      {mods.length === 0 ? <p className="mods-hint">{t('modules.organisation.none')}</p> : (
        <ModuleGroups modules={mods} row={(m) => (
          <>
            <ModuleName m={m} />
            <span className="mods-count">{t('modules.businessesCount', { count: m.businesses })}</span>
            <Button size="sm" variant="secondary" onClick={() => setApply(m)}>{t('modules.apply.button')}</Button>
          </>
        )} />
      )}
      {apply && (
        <ApplyModal module={apply} kind="businesses" onClose={() => setApply(null)}
          load={async () => (await modulesApi.getModuleBusinesses(apply.key)).businesses}
          save={(ids) => modulesApi.setModuleBusinesses(apply.key, ids)}
          onSaved={(r) => { void load(); reload(); void showMessage({ message: t('modules.apply.done.businesses', { on: r.on, off: r.off }), tone: 'success' }); }} />
      )}
    </section>
  );
}

// ── One business, for its tenant (the business's window, Features tab) ──────

export function BusinessModulesTab({ businessId }: { businessId: string }) {
  const { t } = useTranslation('settings');
  const [mods, setMods] = useState<modulesApi.BusinessModuleForTenant[] | null>(null);
  const load = useCallback(() => modulesApi.getBusinessModulesForTenant(businessId).then(setMods).catch(() => setMods([])), [businessId]);
  useEffect(() => { void load(); }, [load]);
  const { reload } = useModules();
  const set = async (m: ModuleDef, has: boolean) => {
    try { await modulesApi.setBusinessModuleForTenant(businessId, m.key, has); await load(); reload(); }
    catch (err: unknown) { void say(err, t('modules.saveFailed')); }
  };
  if (!mods) return <p>{t('modules.loading')}</p>;
  return (
    <section className="mods-panel">
      <p className="mods-hint">{t('modules.business.help')}</p>
      {mods.length === 0 ? <p className="mods-hint">{t('modules.organisation.none')}</p> : (
        <ModuleGroups modules={mods} row={(m) => (
          <>
            <ModuleName m={m} />
            <Switch name={m.key} label={m.has ? t('modules.given') : t('modules.notGiven')} checked={m.has} onChange={(v) => { void set(m, v); }} />
          </>
        )} />
      )}
    </section>
  );
}

// ── The business itself (Settings > Features) ────────────────────────────────

export function OwnModulesPanel({ businessId }: { businessId: string }) {
  const { t } = useTranslation('settings');
  const [mods, setMods] = useState<modulesApi.OwnModule[] | null>(null);
  const load = useCallback(() => modulesApi.getOwnModules(businessId).then(setMods).catch(() => setMods([])), [businessId]);
  useEffect(() => { void load(); }, [load]);
  const { reload } = useModules();
  const set = async (m: modulesApi.OwnModule, inUse: boolean) => {
    if (!inUse) {
      const name = t(`modules.name.${m.key}`, { defaultValue: m.label });
      // What carries on (criterion 11): what is in force keeps going, only new use stops.
      const carries = m.carries_on && m.carries_on.count > 0 ? t(`modules.carriesOn.${m.carries_on.what}`, { count: m.carries_on.count }) : '';
      const ok = await askConfirm({
        title: t('modules.own.offTitle', { module: name }),
        message: [t('modules.own.offMessage', { module: name }), carries].filter(Boolean).join(' '),
        confirmLabel: t('modules.own.switchOff'),
      });
      if (!ok) return;
    }
    try { await modulesApi.setOwnModule(businessId, m.key, inUse); await load(); reload(); }
    catch (err: unknown) { void say(err, t('modules.saveFailed')); }
  };
  if (!mods) return <p>{t('modules.loading')}</p>;
  return (
    <section className="mods-panel">
      <h3>{t('modules.own.title')}</h3>
      <p className="mods-hint">{t('modules.own.help')}</p>
      {mods.length === 0 ? <p className="mods-hint">{t('modules.own.none')}</p> : (
        <ModuleGroups modules={mods} row={(m) => (
          <>
            <ModuleName m={m} />
            <Switch name={m.key} label={m.in_use ? t('modules.on') : t('modules.off')} checked={m.in_use} onChange={(v) => { void set(m, v); }} />
          </>
        )} />
      )}
    </section>
  );
}
