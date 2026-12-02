import { useEffect, useRef, useState } from 'react';
import type { Command, Member, Result } from '../shared/domain.js';
import type { Candidate } from '../shared/project-run.js';
import { clientNames } from '../shared/connections.js';
import { currentLocale, t } from './i18n.js';

type Props = {
  project: string; conversation: string; hasImage: boolean; close(): void; openSettings(): void;
  send(member: Member): Promise<void>; run(command: Command): Promise<Result | undefined>;
};

export function FirstChat({ project, conversation, hasImage, close, openSettings, send, run }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [choices, setChoices] = useState<Candidate[]>();
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    void run({op:'project-options', conversation}).then(result => {
      if (!active) return;
      const available = result && 'candidates' in result ? result.candidates : [];
      const options = available.filter(choice => !hasImage || choice.client === 'codex' || choice.client === 'mock');
      setChoices(options);
      setKey(options.find(choice => choice.model)?.key ?? options[0]?.key ?? '');
    });
    return () => { active = false; };
  }, [conversation, hasImage, run]);
  return <dialog ref={dialog} className="editor" aria-label={t('Start a chat')} onCancel={event => {
    if (saving) event.preventDefault(); else close();
  }}><form onSubmit={async event => {
    event.preventDefault();
    const choice = choices?.find(item => item.key === key);
    if (!choice || saving) return;
    setSaving(true);
    try {
      const locale = currentLocale();
      const result = await run({op:'member',onlyIfEmpty:true,data:{project,name:'',role:locale === 'zh-CN' ? '助理' : 'Assistant',
        autoNameLocale:locale,client:choice.client,model:choice.model,effort:'',instructions:'',canDelegate:false,lead:true}});
      if (result && 'client' in result && 'project' in result) {
        await send(result as Member);
        close();
      }
    } finally { setSaving(false); }
  }}>
    <h2>{t('Start a chat')}</h2>
    <p>{t('This model will answer your message and join this project as its first assistant.')}</p>
    {!choices ? <p role="status">{t('Checking available connections…')}</p> : choices.length
      ? <label>{t('Chat model')}<select value={key} onChange={event => setKey(event.target.value)}>
        {choices.map(choice => <option key={choice.key} value={choice.key}>{t(clientNames[choice.client])} · {choice.model || t(choice.label)}</option>)}
      </select></label> : <p role="status">{t('No compatible chat model is available. Check your connections in Settings.')}</p>}
    <div className="editor-footer row-wrap"><button type="button" className="button" disabled={saving} onClick={close}>{t('Close')}</button>
      {choices?.length === 0
        ? <button type="button" className="button primary" onClick={openSettings}>{t('Open connection settings')}</button>
        : <button type="submit" className="button primary" disabled={!key || saving}>{t('Send message')}</button>}</div>
  </form></dialog>;
}
