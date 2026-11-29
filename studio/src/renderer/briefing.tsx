import { useState } from 'react';
import type { Command, Member, Result, Task } from '../shared/domain.js';

export function BriefReview({ task, members, paused, run }: {
  task: Task; members: Member[]; paused: boolean;
  run: (command: Command) => Promise<Result | undefined>;
}) {
  const [entries, setEntries] = useState(() => task.briefs ?? []);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [saveRoles, setSaveRoles] = useState(false);
  const [sending, setSending] = useState(false);
  const selected = entries.filter(entry => !excluded.includes(entry.member));
  return <form className="brief-review approval" aria-label="Review team briefing" onSubmit={event => {
    event.preventDefault();
    setSending(true);
    void run({ op: 'dispatch-briefs', conversation: task.conversation, task: task.id, briefs: selected, saveRoles })
      .finally(() => setSending(false));
  }}>
    <h3>Review and dispatch team briefs</h3>
    {entries.map((entry, index) => {
      const member = members.find(person => person.id === entry.member);
      const skipped = excluded.includes(entry.member);
      return <fieldset key={entry.member}>
        <legend>{member?.name ?? 'Former member'}</legend>
        <label className="check"><input type="checkbox" checked={!skipped} onChange={event => {
          setExcluded(current => event.target.checked ? current.filter(id => id !== entry.member) : [...current, entry.member]);
        }}/>Include this member</label>
        <label>Role prompt<textarea aria-label="Role prompt" value={entry.rolePrompt} disabled={skipped} rows={3} maxLength={4000} onChange={event => {
          const value = event.target.value;
          setEntries(current => current.map((item, i) => i === index ? { ...item, rolePrompt: value } : item));
        }}/></label>
        <label>Task brief<textarea aria-label="Task brief" value={entry.taskPrompt} disabled={skipped} required rows={4} maxLength={4000} onChange={event => {
          const value = event.target.value;
          setEntries(current => current.map((item, i) => i === index ? { ...item, taskPrompt: value } : item));
        }}/></label>
      </fieldset>;
    })}
    <label className="check"><input type="checkbox" checked={saveRoles} onChange={event => setSaveRoles(event.target.checked)}/>
      Save approved role prompts to the roster</label>
    <button className="button primary" type="submit" disabled={paused || sending || selected.length === 0}>Confirm and dispatch</button>
  </form>;
}
