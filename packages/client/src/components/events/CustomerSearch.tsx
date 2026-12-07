import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as customersApi from '../../api/customers';
import type { Customer } from '../../api/customers';
import { initials } from '../../utils/zonedTime';

/** A customer's name for a list: name, else the name the record shows, email or phone. */
export function customerName(c: Pick<Customer, 'first_name' | 'last_name' | 'display_name' | 'email' | 'phone'>): string {
  return `${c.first_name || ''} ${c.last_name || ''}`.trim() || c.display_name || c.email || c.phone || '';
}

/**
 * Search the business's customers by name, the email before the @, or phone, and pick one.
 * Standalone (no walk-in or new-customer choice), for registering, adding at the door and transferring.
 */
export function CustomerSearch({ businessId, label, onPick, autoFocus }: {
  businessId: string; label: string; onPick: (customer: Customer) => void; autoFocus?: boolean;
}) {
  const { t } = useTranslation('events');
  const [q, setQ] = useState('');
  const [list, setList] = useState<Customer[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let off = false;
    const timer = setTimeout(() => {
      customersApi.getCustomers(businessId, q.trim() ? { search: q.trim(), search_mode: 'booking', limit: 6 } : { limit: 4 })
        .then((r) => { if (!off) { setList(r.data || []); setFailed(false); } })
        .catch(() => { if (!off) { setList([]); setFailed(true); } });
    }, q ? 250 : 0);
    return () => { off = true; clearTimeout(timer); };
  }, [q, businessId]);
  return (
    <div className="mk-f">
      <div className="mk-l">{label}</div>
      <input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('people.searchPlaceholder')} aria-label={label} autoComplete="off" autoFocus={autoFocus} />
      <div className="mk-drop" role="listbox" aria-label={label}>
        <div className="h">{q.trim() ? t('people.found', { count: list.length }) : t('people.recent')}</div>
        {failed && <p className="mk-warn">{t('people.searchFailed')}</p>}
        {list.map((c) => (
          <button key={c.id} type="button" role="option" aria-selected={false} onClick={() => onPick(c)}>
            <span className="av">{initials(customerName(c))}</span>
            <span><b>{customerName(c)}</b></span>
            <small>{[c.email, c.phone].filter(Boolean).join(' · ')}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
