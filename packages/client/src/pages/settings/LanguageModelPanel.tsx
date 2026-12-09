import { useEffect, useState } from 'react';
import { apiClient } from '../../api/client';
import { Button } from '../../design-system/components/actions/Button';
import { Badge } from '../../design-system/components/data/Badge';
import { showMessage } from '../../design-system/components/feedback/dialogs';

/**
 * Configuration > Language model (Phase 43, design 2.1a; DayStream staff only, English like the rest of
 * Configuration): the providers tried in order, their models, whether each key is set in the environment (the keys
 * themselves are never shown or stored), a test per provider, and the daily limit per business.
 */
type Provider = 'groq' | 'google';
interface ProviderSetting { provider: Provider; model: string; enabled: boolean }
interface Settings { providers: ProviderSetting[]; daily_limit_per_business: number; keys: Record<Provider, boolean> }

const NAMES: Record<Provider, string> = { groq: 'GroqCloud', google: 'Google AI Studio' };
const KEY_NAMES: Record<Provider, string> = { groq: 'GROQ_API_KEY', google: 'GOOGLE_AI_API_KEY' };
const URL = '/v1/admin/system-config/language-model';

export function LanguageModelPanel() {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<Provider | null>(null);
  const [results, setResults] = useState<Partial<Record<Provider, { ok: boolean; message: string }>>>({});

  useEffect(() => {
    apiClient.get(URL).then((r) => { setSaved(r.data.data); setForm(r.data.data); })
      .catch(() => { void showMessage({ message: 'The language model settings could not be loaded.', tone: 'error' }); });
  }, []);

  if (!form || !saved) return <p style={s.muted}>Loading...</p>;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const setProvider = (i: number, patch: Partial<ProviderSetting>) => setForm({ ...form, providers: form.providers.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const move = (i: number, by: -1 | 1) => {
    const list = [...form.providers];
    const j = i + by;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    setForm({ ...form, providers: list });
  };
  const save = async () => {
    setSaving(true);
    try {
      const r = await apiClient.put(URL, { providers: form.providers, daily_limit_per_business: form.daily_limit_per_business });
      setSaved(r.data.data); setForm(r.data.data);
      void showMessage({ message: 'Language model settings saved.', tone: 'success' });
    } catch { void showMessage({ message: 'The settings were not saved.', tone: 'error' }); }
    finally { setSaving(false); }
  };
  const test = async (p: ProviderSetting) => {
    setTesting(p.provider);
    try { const r = await apiClient.post(`${URL}/test`, { provider: p.provider, model: p.model }); setResults((x) => ({ ...x, [p.provider]: r.data.data })); }
    catch { setResults((x) => ({ ...x, [p.provider]: { ok: false, message: 'The test could not be run.' } })); }
    finally { setTesting(null); }
  };

  return (
    <div style={s.wrap}>
      <p style={s.muted}>
        Used by Campaigns to turn a business's description of its audience into criteria (and, later, to draft messages). Providers are tried in
        order; when one fails or times out, the next is used. Keys are read from the server's environment (.env) and never stored here. With no payment
        method on the provider's account, its free plan cannot be charged.
      </p>
      <ol style={s.list}>
        {form.providers.map((p, i) => (
          <li key={p.provider} style={s.row}>
            <div style={s.rowHead}>
              <strong style={s.name}>{i + 1}. {NAMES[p.provider]}</strong>
              {form.keys[p.provider] ? <Badge variant="success">Key set</Badge> : <Badge variant="warning">{`${KEY_NAMES[p.provider]} not set`}</Badge>}
              <label style={s.check}><input type="checkbox" checked={p.enabled} onChange={(e) => setProvider(i, { enabled: e.target.checked })} /> Use</label>
              <Button size="sm" variant="ghost" disabled={i === 0} aria-label={`Move ${NAMES[p.provider]} up`} onClick={() => move(i, -1)}>Up</Button>
              <Button size="sm" variant="ghost" disabled={i === form.providers.length - 1} aria-label={`Move ${NAMES[p.provider]} down`} onClick={() => move(i, 1)}>Down</Button>
            </div>
            <label style={s.field}>Model
              <input style={s.input} value={p.model} onChange={(e) => setProvider(i, { model: e.target.value.trim() })} /></label>
            <div style={s.rowHead}>
              <Button size="sm" variant="secondary" loading={testing === p.provider} disabled={!form.keys[p.provider] || !p.model} onClick={() => { void test(p); }}>Test</Button>
              {results[p.provider] && <span style={{ ...s.muted, color: results[p.provider]!.ok ? 'var(--color-success)' : 'var(--color-error)' }}>{results[p.provider]!.message}</span>}
            </div>
          </li>
        ))}
      </ol>
      <label style={s.field}>Requests per business per day
        <input style={{ ...s.input, width: '140px' }} inputMode="numeric" value={String(form.daily_limit_per_business)}
          onChange={(e) => setForm({ ...form, daily_limit_per_business: Number(e.target.value.replace(/\D/g, '') || 0) })} />
        <span style={s.muted}>Protects the free plans. 0 stops the language model for every business.</span>
      </label>
      <div><Button onClick={() => { void save(); }} loading={saving} disabled={!dirty}>Save</Button></div>
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  wrap: { display: 'grid', gap: 'var(--space-md)', maxWidth: '720px' },
  muted: { margin: 0, fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)' },
  list: { margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 'var(--space-sm)' },
  row: { display: 'grid', gap: 'var(--space-sm)', padding: 'var(--space-sm) var(--space-md)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)' },
  rowHead: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-sm)' },
  name: { color: 'var(--color-text)', fontSize: 'var(--font-size-sm)' },
  check: { display: 'flex', alignItems: 'center', gap: 'var(--space-xs)', fontSize: 'var(--font-size-sm)', color: 'var(--color-text)' },
  field: { display: 'grid', gap: '4px', fontSize: 'var(--font-size-sm)', color: 'var(--color-text)', fontWeight: 600 },
  input: { padding: '8px 12px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-background)', color: 'var(--color-text)', fontFamily: 'monospace', fontSize: 'var(--font-size-sm)', fontWeight: 400 },
};
