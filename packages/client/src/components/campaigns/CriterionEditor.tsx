import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CRITERIA, CRITERION_GROUPS, criterionSpec, validateCriteria, SUPPORTED_LANGUAGES } from '@daystream/shared';
import type { Criterion, FieldSpec, LookupKind } from '@daystream/shared';
import { Modal } from '../../design-system/components/feedback/Modal';
import { Button } from '../../design-system/components/actions/Button';
import { MultiSelect } from '../../design-system/components/forms/MultiSelect';
import { CurrencyInput } from '../CurrencyInput';
import { fieldLabel, optionText, languageName } from './criteriaText';

/**
 * Adding or changing one criterion of a campaign's Who (Phase 43, design 2.1: each pill changeable), drawn from the
 * catalog's fields. The server checks it again.
 */
export function CriterionEditor({ initial, languages, options, loadOptions, onSave, onClose }: {
  initial: Criterion | null;
  languages: string[];
  options: Partial<Record<LookupKind, Array<{ id: string; name: string }>>>;
  loadOptions: (kind: LookupKind) => void;
  onSave: (c: Criterion) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('campaigns');
  const [kind, setKind] = useState(initial?.kind ?? '');
  const [value, setValue] = useState<Criterion>(initial ?? { kind: '' });
  const spec = kind ? criterionSpec(kind) : undefined;

  useEffect(() => {
    for (const f of spec?.fields ?? []) if (f.type === 'ids') loadOptions(f.lookup);
  }, [spec, loadOptions]);

  const chooseKind = (k: string) => {
    setKind(k);
    const s = criterionSpec(k);
    // Start each choice on its first option, so the criterion is usable at once.
    const start: Criterion = { kind: k };
    for (const f of s?.fields ?? []) if (f.type === 'choice' && !f.optional) start[f.key] = f.options[0];
    setValue(start);
  };
  const set = (key: string, v: unknown) => setValue((c) => {
    const next: Criterion = { ...c };
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) delete next[key]; else next[key] = v;
    return next;
  });

  const check = useMemo(() => (kind ? validateCriteria([{ ...value, kind }], SUPPORTED_LANGUAGES) : null), [kind, value]);
  const problemFields = new Set((check?.problems ?? []).map((p) => p.field ?? ''));
  const ready = !!check && check.problems.length === 0 && check.criteria.length === 1;

  const field = (f: FieldSpec) => {
    const id = `crit-${f.key}`;
    const label = <span className="cte-label">{fieldLabel(t, kind, f.key)}{!f.optional && <span className="cte-req" aria-hidden="true">*</span>}</span>;
    const bad = problemFields.has(f.key) && value[f.key] !== undefined;
    switch (f.type) {
      case 'choice':
        return (
          <label key={f.key} className="cte-field" htmlFor={id}>{label}
            <select id={id} value={(value[f.key] as string) ?? ''} onChange={(e) => set(f.key, e.target.value || undefined)}>
              {f.optional && <option value="">{t('who.any')}</option>}
              {f.options.map((o) => <option key={o} value={o}>{optionText(t, kind, f.key, o, value)}</option>)}
            </select>
          </label>
        );
      case 'choices': {
        const chosen = (value[f.key] as string[]) ?? [];
        return (
          <fieldset key={f.key} className="cte-choice"><legend>{fieldLabel(t, kind, f.key)}</legend>
            {f.options.map((o) => (
              <label key={o} className="cte-radio"><input type="checkbox" checked={chosen.includes(o)}
                onChange={(e) => set(f.key, e.target.checked ? [...chosen, o] : chosen.filter((x) => x !== o))} /> {optionText(t, kind, f.key, o, value)}</label>
            ))}
          </fieldset>
        );
      }
      case 'languages': {
        const chosen = (value[f.key] as string[]) ?? [];
        return (
          <fieldset key={f.key} className="cte-choice"><legend>{fieldLabel(t, kind, f.key)}</legend>
            {languages.map((o) => (
              <label key={o} className="cte-radio"><input type="checkbox" checked={chosen.includes(o)}
                onChange={(e) => set(f.key, e.target.checked ? [...chosen, o] : chosen.filter((x) => x !== o))} /> {languageName(o)}</label>
            ))}
          </fieldset>
        );
      }
      case 'number':
        return (
          <label key={f.key} className="cte-field" htmlFor={id}>{label}
            <input id={id} inputMode="numeric" aria-invalid={bad} value={value[f.key] === undefined ? '' : String(value[f.key])}
              onChange={(e) => { const d = e.target.value.replace(/\D/g, ''); set(f.key, d === '' ? undefined : Number(d)); }} />
          </label>
        );
      case 'money':
        return (
          <label key={f.key} className="cte-field" htmlFor={id}>{label}
            <CurrencyInput id={id} value={(value[f.key] as number) ?? 0} onChange={(cents) => set(f.key, cents || undefined)} />
          </label>
        );
      case 'texts':
        return (
          <label key={f.key} className="cte-field" htmlFor={id}>{label}
            <input id={id} defaultValue={((value[f.key] as string[]) ?? []).join(', ')}
              onChange={(e) => set(f.key, e.target.value.split(',').map((x) => x.trim()).filter(Boolean))} />
          </label>
        );
      case 'ids': {
        const list = options[f.lookup];
        return (
          <div key={f.key} className="cte-field">
            <MultiSelect label={fieldLabel(t, kind, f.key)} options={(list ?? []).map((o) => ({ id: o.id, label: o.name }))}
              selected={(value[f.key] as string[]) ?? []} onChange={(ids) => set(f.key, ids)}
              emptyMessage={list ? t('who.noOptions') : t('common:loading')} />
          </div>
        );
      }
    }
  };

  return (
    <Modal open onClose={onClose} size="md" title={initial ? t('who.editTitle') : t('who.addTitle')}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common:cancel')}</Button>
        <Button disabled={!ready} onClick={() => { if (check && ready) onSave(check.criteria[0]); }}>{initial ? t('who.update') : t('who.add')}</Button></>}>
      <div className="cte-stack">
        {!initial && (
          <label className="cte-field" htmlFor="crit-kind"><span className="cte-label">{t('who.kind')}</span>
            <select id="crit-kind" value={kind} onChange={(e) => chooseKind(e.target.value)}>
              <option value="">{t('who.chooseKind')}</option>
              {CRITERION_GROUPS.map((g) => (
                <optgroup key={g} label={t(`criteria.group.${g}`)}>
                  {CRITERIA.filter((c) => c.group === g).map((c) => <option key={c.kind} value={c.kind}>{t(`criteria.${c.kind}.label`)}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
        )}
        {initial && <p className="cte-label">{t(`criteria.${kind}.label`)}</p>}
        {spec?.fields.map(field)}
        {kind && !ready && <p className="cte-muted">{t('who.incomplete')}</p>}
      </div>
    </Modal>
  );
}
