import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '../../design-system/components/feedback/Modal';
import { Button } from '../../design-system/components/actions/Button';
import * as eventsApi from '../../api/events';
import type { EventCategory } from '../../api/events';
import { copySnippet, widgetSnippet } from '../CopyWidgetSnippetButton';

/**
 * "Copy widget snippet" for the business's events (spec 51, gap 6, stage 6), beside New Event: the button for the
 * business's website opens the booking widget on its upcoming events, all of them or one category's.
 */
export function EventsSnippetButton({ className, style }: { className?: string; style?: React.CSSProperties }) {
  const { t } = useTranslation('events');
  const [open, setOpen] = useState(false);
  const [categories, setCategories] = useState<EventCategory[]>([]);
  const [category, setCategory] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    eventsApi.getEventCategories().then(setCategories).catch(() => setCategories([]));
  }, [open]);

  const chosen = categories.find((c) => c.id === category);
  const snippet = widgetSnippet(chosen ? chosen.id : 'events', 'events', chosen ? chosen.name : t('snippet.ourEvents'));
  const copy = async () => {
    if (await copySnippet(snippet)) { setCopied(true); setTimeout(() => setCopied(false), 2000); }
  };

  return (
    <>
      <button type="button" className={className} style={style} onClick={() => { setCopied(false); setOpen(true); }}>{t('snippet.button')}</button>
      {open && (
        <Modal open onClose={() => setOpen(false)} title={t('snippet.title')} size="sm"
          footer={<><Button variant="ghost" onClick={() => setOpen(false)}>{t('snippet.close')}</Button><Button onClick={() => { void copy(); }}>{copied ? t('snippet.copied') : t('snippet.copy')}</Button></>}>
          <p style={{ marginTop: 0 }}>{t('snippet.intro')}</p>
          <label htmlFor="evs-category" style={{ display: 'block', fontWeight: 600, marginBottom: 'var(--space-xs)' }}>{t('snippet.which')}</label>
          <select id="evs-category" value={category} onChange={(e) => { setCategory(e.target.value); setCopied(false); }} style={{ width: '100%' }}>
            <option value="">{t('snippet.all')}</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', background: 'var(--color-surface-hover)', padding: 'var(--space-sm)', borderRadius: 'var(--radius-sm)', marginTop: 'var(--space-md)', fontSize: 'var(--font-size-sm)' }}>{snippet}</pre>
        </Modal>
      )}
    </>
  );
}
