import { useState } from 'react';
import type { Command, Conversation, Member, Result } from '../shared/domain.js';
import type { Candidate } from '../shared/project-run.js';
import { clientNames } from '../shared/connections.js';
import { t } from './i18n.js';

type Run = (command: Command, reportError?: (message: string) => void) => Promise<Result | undefined>;
const valueOf = (client: string, model: string) => JSON.stringify([client, model]);
export function ChatModelPicker({ thread, member, run }: { thread: Conversation; member?: Member; run: Run }) {
  const [choices, setChoices] = useState<Candidate[]>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  function load() {
    setLoading(true); setError('');
    void run({ op: 'chat-model-options', conversation: thread.id }, setError).then(result => {
      setChoices(result && 'candidates' in result ? result.candidates : []);
    }).finally(() => setLoading(false));
  }
  const selected = thread.chatModel ? valueOf(thread.chatModel.client, thread.chatModel.model) : '';
  const missing = thread.chatModel && !choices?.some(item => valueOf(item.client, item.model) === selected);
  if (!choices) return <span className="chat-model-picker"><button type="button" className="chat-model-trigger" disabled={loading} onClick={load}>
    {t('Chat model')} · {thread.chatModel ? `${t(clientNames[thread.chatModel.client])} · ${thread.chatModel.model || t('Client default')}` : t('Employee default')} ▾
  </button>{error && <span role="alert">{t(error)}</span>}</span>;
  return <label className="chat-model-picker"><span className="sr-only">{t('Chat model')}</span>
    <select aria-label={t('Chat model')} value={selected} disabled={saving} onChange={event => {
      const choice = choices?.find(item => valueOf(item.client, item.model) === event.target.value);
      setSaving(true); setError('');
      void run({ op: 'chat-model', conversation: thread.id, selection: choice ? { client: choice.client, model: choice.model } : null }, setError)
        .finally(() => setSaving(false));
    }}>
      <option value="">{t('Employee default')} · {member ? `${t(clientNames[member.client])} · ${member.model || t('Client default')}` : t('Unavailable')}</option>
      {missing && <option value={selected}>{t(clientNames[thread.chatModel!.client])} · {thread.chatModel!.model || t('Client default')} ({t('Unavailable')})</option>}
      {choices?.map(item => <option key={valueOf(item.client, item.model)} value={valueOf(item.client, item.model)}>{t(clientNames[item.client])} · {item.model || t(item.label)}</option>)}
    </select>{error && <span role="alert">{t(error)}</span>}
  </label>;
}
