import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CampaignChannel, Criterion } from '@daystream/shared';
import { Button } from '../../design-system/components/actions/Button';
import { errorText } from '../events/eventHelpers';
import { currentLanguage } from '../../i18n';
import * as api from '../../api/campaigns';
import type { ExchangeTurn, InterpretResult } from '../../api/campaigns';

/**
 * The Who sentence and the exchange with the language model (Phase 43, design 2.1b): the business describes who
 * should receive the campaign; the criteria understood appear as pills at once; anything unclear comes back as a
 * question with suggested choices, answered by choosing or typing, until nothing is asked. The business then checks
 * the pills, the count and the list, and saves.
 */
export function AudienceSentence({ businessId, campaignId, initialSentence, initialExchange, channels, onCriteria, onChannel, onTopic }: {
  businessId: string; campaignId: string; initialSentence: string; initialExchange: ExchangeTurn[];
  channels: CampaignChannel[];
  onCriteria: (criteria: Criterion[]) => void;
  onChannel: (channel: CampaignChannel) => void;
  /** What the sentence says the campaign is about: it starts the What's line when that is empty (design 4.4). */
  onTopic?: (topic: string) => void;
}) {
  const { t } = useTranslation('campaigns');
  const [sentence, setSentence] = useState(initialSentence);
  const [exchange, setExchange] = useState<ExchangeTurn[]>(initialExchange);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [last, setLast] = useState<InterpretResult | null>(null);
  // Turns before this index were answered in earlier rounds; the rest are the questions now open.
  const [openFrom, setOpenFrom] = useState(() => initialExchange.filter((x) => x.answer !== null).length);

  const pending = exchange.map((turn, i) => ({ turn, i })).filter((x) => x.i >= openFrom);
  const answeredCount = openFrom;

  const ask = async (turns: ExchangeTurn[]) => {
    setBusy(true); setProblem(null);
    try {
      const answered = turns.filter((x) => x.answer !== null);
      const r = await api.interpretAudience(businessId, campaignId, { sentence: sentence.trim(), exchange: answered, language: currentLanguage() });
      setLast(r);
      setExchange([...answered, ...r.questions.map((q) => ({ question: q.question, choices: q.choices, answer: null }))]);
      setOpenFrom(answered.length);
      setDrafts({});
      onCriteria(r.criteria);
      if (r.topic) onTopic?.(r.topic);
    } catch (err: unknown) { setProblem(errorText(err, t('sentence.failed'))); }
    finally { setBusy(false); }
  };
  const answer = (i: number, value: string) => setExchange((all) => all.map((x, j) => (j === i ? { ...x, answer: value.trim() || null } : x)));
  const sendAnswers = () => {
    // Typed answers count as given; a question left without an answer is dropped.
    const turns = exchange.map((x, i) => (i >= openFrom && drafts[i]?.trim() ? { ...x, answer: drafts[i].trim() } : x));
    void ask(turns);
  };
  const startOver = () => { setExchange([]); setLast(null); setDrafts({}); setOpenFrom(0); };
  const anyAnswer = pending.some(({ i, turn }) => turn.answer !== null || !!drafts[i]?.trim());

  return (
    <div className="cmp-sentence">
      <label className="cte-field" htmlFor="cmp-sentence"><span className="cte-label">{t('sentence.label')}</span>
        <textarea id="cmp-sentence" className="cmp-sentence-box" value={sentence} maxLength={500} placeholder={t('sentence.placeholder')}
          onChange={(e) => setSentence(e.target.value)} />
        <span className="cte-muted">{t('sentence.hint')}</span>
      </label>
      <div className="cte-actions">
        <Button onClick={() => { void ask(exchange); }} loading={busy} disabled={!sentence.trim()}>{t('sentence.find')}</Button>
        {exchange.length > 0 && <Button variant="ghost" disabled={busy} onClick={startOver}>{t('sentence.startOver')}</Button>}
      </div>
      {problem && <p className="cte-error" role="alert">{problem}</p>}

      {exchange.length > 0 && (
        <ol className="cmp-exchange" aria-label={t('sentence.exchange')}>
          {exchange.map((turn, i) => (
            <li key={`${i}-${turn.question}`} className="cmp-turn">
              <p className="cmp-question">{turn.question}</p>
              {i < openFrom ? (
                <p className="cte-muted">{t('sentence.answered', { answer: turn.answer })}</p>
              ) : (
                <div className="cte-stack">
                  {turn.choices.length > 0 && (
                    <div className="cte-row" role="group" aria-label={t('sentence.choices')}>
                      {turn.choices.map((c) => (
                        <button key={c} type="button" className="cte-chip" aria-pressed={turn.answer === c} onClick={() => answer(i, turn.answer === c ? '' : c)}>{c}</button>
                      ))}
                    </div>
                  )}
                  <input aria-label={t('sentence.ownAnswer')} placeholder={t('sentence.ownAnswer')} value={drafts[i] ?? ''}
                    onChange={(e) => { setDrafts({ ...drafts, [i]: e.target.value }); if (turn.answer !== null) answer(i, ''); }} />
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      {pending.length > 0 && (
        <div className="cte-actions">
          <Button onClick={sendAnswers} loading={busy} disabled={!anyAnswer}>{t('sentence.sendAnswers')}</Button>
          {answeredCount >= 3 && <span className="cte-muted">{t('sentence.editPills')}</span>}
        </div>
      )}

      {last && pending.length === 0 && <p className="cte-muted" aria-live="polite">{last.criteria.length ? t('sentence.understood') : t('sentence.nothing')}</p>}
      {last && last.ignored.length > 0 && <p className="cte-warn">{t('sentence.ignored')}</p>}
      {last && last.unsupported.length > 0 && <p className="cte-warn">{t('sentence.unsupported', { parts: last.unsupported.join('; ') })}</p>}
      {last?.channel && !channels.includes(last.channel) && (
        <div className="cte-row">
          <span className="cte-muted">{t('sentence.channelSuggested', { channel: t(`channel.${last.channel}`) })}</span>
          <Button size="sm" variant="secondary" onClick={() => { if (last.channel) onChannel(last.channel); }}>{t('sentence.useChannel', { channel: t(`channel.${last.channel}`) })}</Button>
        </div>
      )}
    </div>
  );
}
