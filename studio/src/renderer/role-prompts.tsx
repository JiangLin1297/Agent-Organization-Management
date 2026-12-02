import { useState } from 'react';
import { currentLocale, t } from './i18n.js';

interface RolePrompt { id: string; name: string; role: string; instructions: string }
const libraryKey = 'aom.employee-prompts.v1';

const official = [
  { id: 'tester', name: 'QA tester', role: 'QA tester', instructions: `Derive test cases from the approved acceptance criteria. Cover the main user flow, one edge case, and failure recovery. Execute tests only when you have the necessary tools and permission. Record evidence for each result. Never claim a test ran if you could only inspect code or plan the test.
For an ordinary task or chat, return Markdown with a verdict (Pass, Fail, or Blocked), a table of checks and evidence, defects with severity and reproduction steps, and remaining risks. If the workflow requires structured JSON, follow that schema and include the key observation in feedback.` },
  { id: 'assistant', name: 'Project assistant', role: 'Project assistant', instructions: `Clarify the goal before delegating. Ask up to three questions about decisions that change scope, priority, or acceptance. Offer reversible defaults for minor details. Separate confirmed decisions, assumptions and deferred items. Present a concise plan with owners, dependencies, deliverables and verifiable acceptance criteria. Wait for confirmation before dispatching work.` },
  { id: 'executor', name: 'Implementation specialist', role: 'Implementation specialist', instructions: `Follow the approved scope and produce the requested deliverable. Use the approved inputs and note missing facts. Report what changed, how it was verified, and which checks remain. Ask for a decision when missing information would cause irreversible work or material changes to the project.` },
];

const chinese = [
  { name: '测试员', role: '测试员', instructions: `按已批准的验收标准设计测试，覆盖主流程、至少一个边界情况和失败恢复。只有具备工具和授权时才执行测试，为每项结论附上可核查的证据。只能读代码或制定测试计划时，明确写出哪些检查未运行。
普通任务或对话使用 Markdown，依次输出总判定（通过、失败或阻塞）、检查与证据表、缺陷（含严重度与复现步骤）、遗留风险。项目审核要求结构化 JSON 时，遵循规定格式，把关键证据写入反馈字段。` },
  { name: '项目助理', role: '项目助理', instructions: `先澄清目标再分工。最多询问三个会改变范围、优先级或验收标准的问题。对容易调整的细节给出默认建议。区分用户已确认的决定、待验证的假设和后续范围。用简洁计划写明负责人、依赖、交付物和可核验的验收标准，等待用户确认再派单。` },
  { name: '实施专员', role: '实施专员', instructions: `根据批准的范围交付成果。使用已批准的输入并列出缺失事实。说明做了哪些改动、如何验证，以及哪些检查仍待完成。信息缺失会导致不可逆操作或显著改变项目时，先请用户决定。` },
];

function readLibrary(): RolePrompt[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(libraryKey) ?? '[]');
    return Array.isArray(items) ? items.filter((item): item is RolePrompt => item &&
      typeof item.id === 'string' && typeof item.name === 'string' && typeof item.role === 'string' &&
      typeof item.instructions === 'string') : [];
  } catch { return []; }
}

export function RolePromptLibrary({ role, instructions, onApply, limit = 4000 }: {
  role: string; instructions: string; onApply(prompt: Pick<RolePrompt, 'role' | 'instructions'>): void; limit?: number;
}) {
  const [selection, setSelection] = useState('');
  const [name, setName] = useState('');
  const [status, setStatus] = useState('');
  const [items, setItems] = useState(readLibrary);
  const builtIn = official.map((entry, index) => currentLocale() === 'zh-CN' ? { ...entry, ...chinese[index] } : entry);
  const selected = [...builtIn, ...items].find(entry => entry.id === selection);
  const editable = items.some(item => item.id === selection);
  const saveable = name.trim() && role.trim() && instructions.trim() && instructions.length <= limit;

  function save(update: boolean) {
    if (!saveable) return;
    const id = update && editable ? selection : crypto.randomUUID();
    const entry = { id, name: name.trim(), role: role.trim(), instructions: instructions.trim() };
    const library = readLibrary();
    const next = update ? library.map(item => item.id === id ? entry : item) : [...library, entry];
    try {
      localStorage.setItem(libraryKey, JSON.stringify(next));
      setItems(next);
      setSelection(id);
      setStatus(t('Employee prompt saved.'));
    } catch { setStatus(t('Studio could not save this employee prompt.')); }
  }

  return <details className="role-prompt-library">
    <summary>{t('Employee prompt library')}</summary>
    <label>{t('Prompt template')}<select value={selection} onChange={event => {
      const id = event.target.value;
      setItems(readLibrary());
      setSelection(id);
      setName(readLibrary().find(item => item.id === id)?.name ?? '');
      setStatus('');
    }}>
      <option value="">{t('Choose a prompt')}</option>
      <optgroup label={t('Built-in prompts')}>{builtIn.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</optgroup>
      {items.length > 0 && <optgroup label={t('My prompts')}>{items.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</optgroup>}
    </select></label>
    <button type="button" className="button compact" disabled={!selected || selected.instructions.length > limit} onClick={() => {
      if (!selected || selected.instructions.length > limit) return;
      onApply({ role: selected.role, instructions: selected.instructions });
      setStatus(t('Prompt applied. You can edit the role and responsibilities below.'));
    }}>{t('Apply prompt')}</button>
    {selected && selected.instructions.length > limit && <p>{t('This prompt exceeds the instruction limit for this plan.')}</p>}
    <details>
      <summary>{t('Save current role and responsibilities as a prompt')}</summary>
      <label>{t('Prompt name')}<input value={name} maxLength={80} onChange={event => setName(event.target.value)}/></label>
      <div className="row row-wrap">
        <button type="button" className="button compact" disabled={!saveable} onClick={() => save(false)}>{t('Save as new prompt')}</button>
        {editable && <button type="button" className="button compact" disabled={!saveable} onClick={() => save(true)}>{t('Update selected prompt')}</button>}
      </div>
    </details>
    {status && <p role="status">{status}</p>}
  </details>;
}
