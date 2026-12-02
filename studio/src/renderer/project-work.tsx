import { RolePromptLibrary } from './role-prompts.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Command, Member, Result, Task } from '../shared/domain.js';
import { defaultMemberName, isStudioLocale, memberNameLimit } from '../shared/language.js';
import { canReportTo } from '../shared/reporting.js';
import { HrBenchmarkDialog, type HireProps } from './hr-benchmark.js';
import { currentLocale, t } from './i18n.js';
import { clientNames } from '../shared/connections.js';
import { orgTemplates } from '../shared/org-template.js';
import { fullBudget, minimumRuns } from '../shared/project-budget.js';
import { eligibleStaffing, orgTemplate, type Candidate, type FlowWork, type OrgTemplate, type ProjectPlan, type ProjectRun } from '../shared/project-run.js';

type Run = (command: Command) => Promise<Result | undefined>;
const label = (candidate: Pick<Candidate, 'client' | 'model' | 'label'>) => candidate.client === 'mock'
  ? t('Simulation') : `${clientNames[candidate.client]} · ${candidate.model || t(candidate.label)}`;
const phases = {
  planning: 'Drafting organization', approval: 'Waiting for approval', running: 'In progress',
  delivered: 'Delivered', blocked: 'Needs attention', cancelled: 'Cancelled',
};

function stageName({ stage, revision }: FlowWork) {
  const stages = { plan: 'Planning', execute: revision ? 'Revision' : 'Execution', review: 'Independent review', deliver: 'Delivery' };
  return t(stages[stage]);
}

export function ChoosePlanner({ conversation, goal, run, close, started }: {
  conversation: string; goal: string; run: Run; close(): void; started(): void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [candidates, setCandidates] = useState<Candidate[]>();
  const [selected, setSelected] = useState('');
  const [shortlist, setShortlist] = useState<string[]>([]);
  const [locale, setLocale] = useState(currentLocale);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    modal.current?.showModal();
    let live = true;
    void run({ op: 'project-options', conversation }).then(value => {
      if (!live) return;
      const options = (value as { candidates: Candidate[] } | undefined)?.candidates ?? [];
      setCandidates(options);
      setShortlist(options.map(option => option.key));
      setSelected(options.find(option => option.client === options[0]?.client && option.model)?.key ?? options[0]?.key ?? '');
    });
    return () => { live = false; };
  }, [conversation, run]);
  async function start(template?: OrgTemplate) {
    if (saving || !candidates?.length) return;
    let command: Command;
    if (template) command = { op: 'template-project', conversation, goal, template, locale };
    else {
      const planner = candidates.find(candidate => candidate.key === selected);
      if (!planner || !shortlist.length) return;
      command = { op: 'plan-project', conversation, goal, client: planner.client, model: planner.model, locale,
        candidates: candidates.filter(candidate => shortlist.includes(candidate.key)).map(({ client, model }) => ({ client, model })) };
    }
    setSaving(true);
    setFailed(false);
    try {
      if (await run(command) === null) started();
      else setFailed(true);
    } finally { setSaving(false); }
  }
  return <dialog ref={modal} className="editor" aria-label={t("Plan project")} onCancel={close}>
    <form onSubmit={event => {
      event.preventDefault();
      void start();
    }}>
      <h2>{t("Plan project")}</h2>
      <label>{t("Project language")}<select value={locale} disabled={saving} onChange={event => {
        if (isStudioLocale(event.target.value)) setLocale(event.target.value);
      }}>
        <option value="en" lang="en">English</option>
        <option value="zh-CN" lang="zh-CN">简体中文</option>
      </select></label>
      <fieldset className="org-template-options">
        <legend>{t('Organization templates')}</legend>
        <p className="muted">{t('Choose a template to edit its staffing, tasks, and reviews before approving the run budget.')}</p>
        {orgTemplate.options.map(template => <button className="button" type="button" key={template} disabled={saving || !candidates?.length}
          onClick={() => void start(template)}>
          <strong>{t(orgTemplates[template].title)}</strong><span>{t(orgTemplates[template].summary)}</span>
        </button>)}
      </fieldset>
      {!candidates ? <p role="status">{t("Checking available connections…")}</p> : candidates.length === 0
        ? <p role="status">{t("Connect a model in Settings to plan this project.")}</p>
        : <label>{t("Planning model")}<select value={selected} onChange={event => setSelected(event.target.value)}>
          {candidates.map(candidate => <option key={candidate.key} value={candidate.key}>{label(candidate)}</option>)}
        </select></label>}
      {candidates && candidates.length > 0 && <fieldset className="candidate-shortlist">
        <legend>{t("Models available to the proposed team")}</legend>
        <p className="muted">{t("Only selected models can be proposed for team roles. The planning model is chosen separately.")}</p>
        <div className="row-wrap">
          <button type="button" className="button compact" onClick={() => setShortlist(candidates.map(candidate => candidate.key))}>{t("Select all models")}</button>
          <button type="button" className="button compact" onClick={() => setShortlist([])}>{t("Clear models")}</button>
        </div>
        {candidates.map(candidate => <label className="check" key={candidate.key}>
          <input type="checkbox" checked={shortlist.includes(candidate.key)} onChange={event => setShortlist(previous => event.target.checked
            ? [...previous, candidate.key] : previous.filter(key => key !== candidate.key))}/> {label(candidate)}
        </label>)}
        {shortlist.length === 0 && <p role="status">{t("Select at least one team model.")}</p>}
      </fieldset>}
      <p className="muted">{t("Drafting authorizes one agent run. You approve the team and execution budget before anyone starts work.")}</p>
      {saving && <p role="status">{t('Preparing the proposal…')}</p>}
      {failed && <p role="alert">{t("The proposal could not start. Close this dialog to see details.")}</p>}
      <div className="editor-footer row-wrap">
        <button type="button" className="button" onClick={close} disabled={saving}>{t("Close")}</button>
        <button className="button primary" type="submit" disabled={!selected || !shortlist.length || saving}>{t("Draft organization")}</button>
      </div>
    </form>
  </dialog>;
}

function OrganizationChart({ plan, candidates, locale }: {
  plan: ProjectPlan; candidates: Candidate[]; locale?: ProjectRun['locale'];
}) {
  function branch(key: string, path: string[]) {
    const member = plan.members.find(person => person.key === key);
    if (!member || path.includes(key)) return null;
    const candidate = candidates.find(item => item.key === member.candidate);
    const children = plan.members.filter(person => person.reportsTo === key);
    const automatic = candidate && member.name === defaultMemberName(member.role, candidate.client, candidate.model, locale);
    return <li key={member.key}>
      <details className="org-person">
        <summary><strong>{member.name}</strong>
          {!automatic && <span>{member.role}</span>}
          {!automatic && candidate && <small>{label(candidate)}</small>}
        </summary>
        <p>{member.rationale}</p><p>{member.instructions}</p>
      </details>
      {children.length > 0 && <ul>{children.map(person => branch(person.key, [...path, key]))}</ul>}
    </li>;
  }
  return <ul className="org-chart" aria-label={t("Organization chart")}>{branch(plan.manager, [])}</ul>;
}

function Tasks({ plan, tasks }: { plan: ProjectPlan; tasks: Task[] }) {
  return <ol className="work-steps" aria-label={t("Task dependencies")}>
    {plan.steps.map(step => {
      const worker = plan.members.find(member => member.key === step.assignee);
      const reviewer = plan.members.find(member => member.key === step.reviewer);
      const current = tasks.filter(task => task.flow?.step === step.key);
      return <li key={step.key}>
        <strong>{step.title}</strong><p>{worker?.name}{reviewer ? ` · ${t('Review by')} ${reviewer.name}` : ''}</p>
        {step.dependsOn.length > 0 && <small>{t("After")} {step.dependsOn.map(key => plan.steps.find(item => item.key === key)?.title).join(', ')}</small>}
        <details><summary>{t("Brief and acceptance")}</summary><p>{step.brief}</p><p>{step.acceptance}</p></details>
        {current.map(task => <details key={task.id}>
          <summary>{task.flow && stageName(task.flow)} · {t(task.status)}</summary>
          {task.error && <p>{task.error}</p>}
          {task.result && <p className="work-result">{formatResult(task)}</p>}
        </details>)}
      </li>;
    })}
  </ol>;
}

function formatResult(task: Task) {
  if (task.flow?.stage !== 'review' || !task.result) return task.result;
  try {
    const review = JSON.parse(task.result) as { decision: string; feedback: string };
    return `${t(review.decision === 'pass' ? 'Passed' : 'Changes requested')} · ${review.feedback}`;
  } catch { return task.result; }
}

function LiveProjectStage({ item, tasks, roster }: { item: ProjectRun; tasks: Task[]; roster: Member[] }) {
  const active = tasks.filter(task => task.status === 'running' || task.status === 'queued');
  return <div className="work-live-stage" role="status">
    <span className="work-live-label">{t(active.length > 1 ? 'Current actions' : 'Current action')}</span>
    {active.map(task => {
      const flow = task.flow!;
      const step = item.plan?.steps.find(entry => entry.key === flow.step);
      const seat = Object.keys(item.members ?? {}).find(key => item.members?.[key] === task.member);
      const employee = roster.find(entry => entry.id === task.member)?.name ??
        item.plan?.members.find(entry => entry.key === seat)?.name;
      return <p className="work-live-task" key={task.id}>
        <strong>{stageName(flow)} · {t(task.status)}</strong>
        {flow.step && <span>{step?.title ?? t('Task title unavailable')}</span>}
        <span>{employee ?? (flow.stage === 'plan' ? label(item.planner) : t('Assigned employee unavailable'))}</span>
      </p>;
    })}
    {!active.length && <span>{t(item.status === 'planning' ? 'Waiting for the planning stage to appear.' : 'Waiting for the next stage to appear.')}</span>}
  </div>;
}

export function ProjectRunCard({ item, tasks, roster, stopped, projectActive, run, hire, delivery }: {
  roster: Member[]; item: ProjectRun; tasks: Task[]; stopped: boolean; projectActive: boolean;
  run: Run; hire: HireProps; delivery?: ReactNode;
}) {
  const [repeating, setRepeating] = useState(false);
  const belongs = tasks.filter(task => task.flow?.run === item.id);
  const failedTask = item.failedTask ? belongs.find(task => task.id === item.failedTask) : belongs.at(-1);
  const canRetry = item.status === 'blocked' && item.budget && item.budget < 24 && failedTask?.status === 'failed';
  const usage = belongs.reduce((sum, task) => ({
    input: sum.input + (task.usage?.input ?? 0), output: sum.output + (task.usage?.output ?? 0),
  }), { input: 0, output: 0 });
  const observed = belongs.filter(task => task.usage).length;
  return <section className="project-work" aria-label={t("Project delivery")}>
    <div className="work-title"><h3>{t(phases[item.status])}</h3><span>{item.used}{item.budget ? ` / ${item.budget}` : ''} {t(item.used === 1 && !item.budget ? 'agent run' : 'agent runs')}</span></div>
    <p>{item.goal}</p>
    {(item.status === 'planning' || item.status === 'running') && <LiveProjectStage item={item} tasks={belongs} roster={roster}/>}
    {item.status === 'approval' && <p className="muted">{t('Review the team and run budget to start execution.')}</p>}
    {item.template && <p className="muted">{t('Template')} · {t(orgTemplates[item.template].title)}</p>}
    {item.error && <p role="status">{t(item.error)}</p>}
    {canRetry &&
      <button type="button" className="button compact" disabled={stopped} onClick={() => void run({
        op:'retry-project-stage', conversation:item.conversation, run:item.id, task:failedTask.id,
      })}>{t('Retry failed stage (+1 authorized run)')}</button>}
    {item.plan && item.status === 'approval' && <ApprovePlan key={item.id} roster={roster} item={item} plan={item.plan} stopped={stopped} run={run} hire={hire}/>}
    {item.plan && item.status !== 'approval' && <details className="work-details">
      <summary>{t("Organization and task history")}</summary>
      <OrganizationChart plan={item.plan} candidates={item.candidates} locale={item.locale}/>
      <Tasks plan={item.plan} tasks={belongs}/>
    </details>}
    {delivery && <section className="work-delivery">
      <h4>{t('Deliverables')}</h4>
      {delivery}
    </section>}
    {item.status === 'delivered' && <><DeliveryAssessment item={item} run={run}/>{item.plan && item.members && <button type="button" className="button compact" disabled={stopped || projectActive || repeating} onClick={() => {
      setRepeating(true);
      void run({ op: 'repeat-project', conversation: item.conversation, run: item.id }).finally(() => setRepeating(false));
    }}>{t('Repeat this workflow')}</button>}</>}
    {observed > 0 && <small>{t("Reported tokens ·")} {usage.input.toLocaleString()} {t("input ·")} {usage.output.toLocaleString()} {t("output ·")} {observed}/{belongs.length} {t("metered runs")}
      {belongs.some(task => task.usage?.cachedInput !== undefined) && <> · {belongs.reduce((sum, task) => sum + (task.usage?.cachedInput ?? 0), 0).toLocaleString()} {t("reported cache-read tokens")}</>}</small>}
  </section>;
}

function DeliveryAssessment({ item, run }: { item: ProjectRun; run: Run }) {
  const [feedback, setFeedback] = useState('');
  const [sending, setSending] = useState(false);
  const actions = item.deliveryActions ?? [];
  const latest = actions.at(-1);
  async function record(decision: 'accepted' | 'changes-requested') {
    if (sending) return;
    setSending(true);
    try {
      const result = await run({ op: 'record-delivery-decision', conversation: item.conversation, run: item.id,
        data: { decision, feedback } });
      if (result === null) setFeedback('');
    } finally { setSending(false); }
  }
  return <div className="work-approval">
    <h4>{t('Your delivery assessment')}</h4>
    {latest ? <p role="status">{t('Current decision:')} {t(latest.decision === 'accepted' ? 'Accepted' : 'Changes requested')}
      {latest.feedback && <> · {latest.feedback}</>}</p> : <p>{t('No delivery decision recorded yet.')}</p>}
    <details><summary>{t('Feedback and assessment history')}{actions.length > 0 && ` · ${actions.length}`}</summary>
      <label>{t('Feedback (optional)')}<textarea value={feedback} maxLength={2000} rows={2}
        onChange={event => setFeedback(event.target.value)}/></label>
      {actions.length > 0 && <ol aria-label={t('Assessment history')}>{actions.map((action, index) => <li key={index}>{t(action.decision === 'accepted' ? 'Accepted' : 'Changes requested')}
        {' · '}{new Date(action.recorded).toLocaleString(currentLocale())}{action.feedback && <> · {action.feedback}</>}</li>)}</ol>}
    </details>
    <p className="muted">{t('Recording your decision does not start another agent run.')}</p>
    <div className="row-wrap">
      <button type="button" className="button compact" disabled={sending} onClick={() => void record('accepted')}>{t('Accept delivery')}</button>
      <button type="button" className="button compact" disabled={sending} onClick={() => void record('changes-requested')}>{t('Request changes')}</button>
    </div>
  </div>;
}

function ApprovePlan({ item, plan, roster, stopped, run, hire }: { roster: Member[]; item: ProjectRun; plan: ProjectPlan; stopped: boolean; run: Run; hire: HireProps }) {
  const [draft, setDraft] = useState(plan);
  const [showCatalog, setShowCatalog] = useState(false);
  const [staffing, setStaffing] = useState<Record<string, string>>(() => eligibleStaffing(plan, item.candidates, roster, item.suggestedStaffing ?? {}));
  const [localHandoff, setLocalHandoff] = useState(item.localHandoff ?? false);
  const [parallel, setParallel] = useState(item.parallel ?? false);
  const [goal, setGoal] = useState(item.goal);
  const planningRuns = item.repeatedFrom || item.template ? 0 : 1;
  const reviewRuns = draft.steps.filter(step => step.reviewer).length;
  const minimum = minimumRuns(draft, localHandoff, planningRuns);
  const maximum = fullBudget(draft, localHandoff, planningRuns);
  const [budget, setBudget] = useState(maximum);
  const [sending, setSending] = useState(false);
  const newRole = useRef<string>(null);
  const lines = new Map(draft.members.map(member => [member.key, member.reportsTo]));
  const incomplete = !goal.trim() || draft.members.some(member => !member.role.trim() || !member.instructions.trim()) ||
    draft.steps.some(step => !step.title.trim() || !step.brief.trim() || !step.acceptance.trim());
  function changeManager(manager: string) {
    const reportsTo = new Map(lines);
    let previous: string | null = null;
    let current: string | null | undefined = manager;
    while (current) {
      const priorSupervisor = lines.get(current);
      reportsTo.set(current, previous);
      previous = current;
      current = priorSupervisor;
    }
    setDraft({ ...draft, manager, members: draft.members.map(member => ({ ...member, reportsTo: reportsTo.get(member.key) ?? null })) });
  }
  function updateAssignment(updated: ProjectPlan['steps'][number]) {
    const next = { ...draft, steps: draft.steps.map(step => step.key === updated.key ? updated : step) };
    setDraft(next);
    setBudget(value => value === maximum ? fullBudget(next, localHandoff, planningRuns) : Math.max(minimumRuns(next, localHandoff, planningRuns), Math.min(value, fullBudget(next, localHandoff, planningRuns))));
  }
  function addRole() {
    const candidate = item.candidates[0];
    const key = `role-${draft.members.length + 1}`;
    const chinese = item.locale === 'zh-CN';
    const role = chinese ? '新岗位' : 'New role';
    newRole.current = key;
    setDraft({ ...draft, members: [...draft.members, { key, role, reportsTo: draft.manager, candidate: candidate.key,
      name: defaultMemberName(role, candidate.client, candidate.model, item.locale), instructions: '',
      rationale: chinese ? '审批时添加的岗位。' : 'Role added during approval.' }] });
  }
  return <form className="work-approval" onSubmit={event => {
    event.preventDefault();
    if (incomplete || sending) return;
    setSending(true);
    void run({ op: 'approve-project', conversation: item.conversation, run: item.id, plan: draft, budget, localHandoff, parallel, staffing, ...(item.repeatedFrom || item.template ? { goal } : {}) })
      .finally(() => setSending(false));
  }}>
    {item.repeatedFrom && <p className="muted">{t('This proposal reuses the previous workflow. No agent run starts until you approve it.')}</p>}
    {item.template && <p className="muted">{t('This template has used 0 agent runs. Execution starts after approval.')}</p>}
    {(item.repeatedFrom || item.template) && <label>{t('Project goal')}<textarea value={goal} maxLength={16000} rows={3} required onChange={event => setGoal(event.target.value)}/></label>}
    <h4>{t("Organization")}</h4>
    <button type="button" className="button compact" onClick={() => setShowCatalog(true)}>{t("Compare models")}</button>
    {showCatalog && <HrBenchmarkDialog run={run} {...hire} close={() => setShowCatalog(false)}/>}
    <OrganizationChart plan={draft} candidates={item.candidates} locale={item.locale}/>
    <details><summary>{t('Edit team and reporting lines')}</summary>
      <label className="work-manager">{t('Project manager')}<select value={draft.manager} onChange={event => changeManager(event.target.value)}>
        {draft.members.map(member => <option key={member.key} value={member.key}>{member.name}</option>)}
      </select></label>
      {draft.members.map(member => {
        const selected = item.candidates.find(candidate => candidate.key === member.candidate)!;
        const generated = defaultMemberName(member.role, selected.client, selected.model, item.locale);
        const update = (fields: Partial<typeof member>) => setDraft(previous => ({
          ...previous, members: previous.members.map(person => person.key === member.key ? { ...person, ...fields } : person),
        }));
        return <fieldset className="work-member-edit" key={member.key}>
          <legend>{member.role}</legend>
          <label>{t('Role')}<input value={member.role} maxLength={120} ref={field => {
            if (field && newRole.current === member.key) { field.focus(); field.select(); newRole.current = null; }
          }} onChange={event => {
            const role = event.target.value;
            update({ role, name: member.name === generated ? defaultMemberName(role, selected.client, selected.model, item.locale) : member.name });
          }}/></label>
          {roster.length > 0 && <label>{t("Staff this role")}<select value={staffing[member.key] ?? ''} onChange={event => {
            const next = { ...staffing };
            if (event.target.value) next[member.key] = event.target.value;
            else delete next[member.key];
            setStaffing(next);
          }}>
            <option value="">{t("Hire a new employee")}</option>
            {roster.filter(person => person.client === selected.client && person.model === selected.model &&
              (person.id === staffing[member.key] || !Object.values(staffing).includes(person.id)))
              .map(person => <option key={person.id} value={person.id}>{person.name} · {person.role}</option>)}
          </select></label>}
          <label>{t("Display name")}<input disabled={Boolean(staffing[member.key])} value={staffing[member.key] ? roster.find(person => person.id === staffing[member.key])?.name ?? '' : member.name === generated ? '' : member.name} placeholder={generated}
            maxLength={memberNameLimit} onChange={event => update({ name: event.target.value.trim() ? event.target.value : generated })}/></label>
          <label>{t("Model")}<select value={member.candidate} onChange={event => {
            const next = item.candidates.find(candidate => candidate.key === event.target.value)!;
            setStaffing(previous => { const updated = { ...previous }; delete updated[member.key]; return updated; });
            update({ candidate: next.key, name: member.name === generated
              ? defaultMemberName(member.role, next.client, next.model, item.locale) : member.name });
          }}>
            {item.candidates.map(candidate => <option key={candidate.key} value={candidate.key}>{label(candidate)}</option>)}
          </select></label>
          {member.key !== draft.manager && <label>{t('Reports to')}<select value={member.reportsTo ?? ''}
            onChange={event => update({ reportsTo: event.target.value })}>
            {draft.members.filter(person => canReportTo(lines, member.key, person.key))
              .map(person => <option key={person.key} value={person.key}>{person.name}</option>)}
          </select></label>}
          <RolePromptLibrary role={member.role} instructions={member.instructions} limit={2000} onApply={prompt => update({
            ...prompt, name: member.name === generated ? defaultMemberName(prompt.role, selected.client, selected.model, item.locale) : member.name,
          })}/>
          <label>{t('Responsibilities')}<textarea value={member.instructions} rows={3} maxLength={2000}
            onChange={event => update({ instructions: event.target.value })}/></label>
        </fieldset>;
      })}
      {item.template && draft.members.length < 6 && <button type="button" className="button compact" onClick={addRole}>{t('Add project role')}</button>}
    </details>
    <h4>{t("Tasks and acceptance")}</h4><Tasks plan={draft} tasks={[]}/>
    <details><summary>{t('Edit task assignments')}</summary>
      {draft.steps.map(step => <fieldset className="work-member-edit" key={step.key}>
        <legend>{step.title}</legend>
        <label>{t('Task title')}<input value={step.title} maxLength={120} required onChange={event => updateAssignment({ ...step, title: event.target.value })}/></label>
        <label>{t('Task brief and facts')}<textarea value={step.brief} maxLength={2000} rows={4} required onChange={event => updateAssignment({ ...step, brief: event.target.value })}/></label>
        <label>{t('Acceptance criteria')}<textarea value={step.acceptance} maxLength={2000} rows={4} required onChange={event => updateAssignment({ ...step, acceptance: event.target.value })}/></label>
        <label>{t('Task owner')}<select value={step.assignee} onChange={event => {
          const assignee = event.target.value;
          updateAssignment({ ...step, assignee, reviewer: step.reviewer === assignee ? step.assignee : step.reviewer });
        }}>
          {draft.members.map(member => <option key={member.key} value={member.key}>{member.name}</option>)}
        </select></label>
        <label>{t('Reviewer')}<select value={step.reviewer ?? ''}
          onChange={event => updateAssignment({ ...step, reviewer: event.target.value || null })}>
          <option value="">{t('No reviewer')}</option>
          {draft.members.filter(member => member.key !== step.assignee)
            .map(member => <option key={member.key} value={member.key}>{member.name}</option>)}
        </select></label>
        {step.dependsOn.length > 0 && <fieldset className="work-dependency-headings">
          <legend>{t('Headings to use from dependency outputs')}</legend>
          <p className="muted">{t('Enter an exact Markdown heading without the # marks. Studio passes the full output if the heading is blank, missing, or appears more than once.')}</p>
          {step.dependsOn.map(dependency => <label key={dependency}>
            {draft.steps.find(entry => entry.key === dependency)?.title ?? dependency}
            <input value={step.handoffHeadings?.[dependency] ?? ''} maxLength={120}
              onChange={event => {
                const heading = event.target.value.trimStart();
                const handoffHeadings = { ...step.handoffHeadings };
                if (heading) handoffHeadings[dependency] = heading;
                else delete handoffHeadings[dependency];
                updateAssignment({ ...step, handoffHeadings });
              }}/>
          </label>)}
        </fieldset>}
      </fieldset>)}
    </details>
    <label><input type="checkbox" checked={parallel} onChange={event => setParallel(event.target.checked)}/>{' '}
      {t('Run independent tasks in parallel')}</label>
    {parallel && <p className="muted">{t('Up to two different employees can work at once. Integration waits for both handoffs, and the approved run budget still applies.')}</p>}
    <label><input type="checkbox" checked={localHandoff} onChange={event => {
      const enabled = event.target.checked;
      setLocalHandoff(enabled);
      setBudget(value => Math.max(minimumRuns(draft, enabled, planningRuns), Math.min(fullBudget(draft, enabled, planningRuns), value + (enabled ? -1 : 1))));
    }}/> {t("Deliver files directly and skip the final model summary")}</label>
    <label>{t("Agent-run budget")} <input type="number" value={budget || ''} required min={minimum} max={maximum}
      onChange={event => setBudget(Number(event.target.value))}/></label>
    <p className="work-budget-breakdown">{t('Planning used {planning} · Execution {execution} · Independent review {review} · Delivery {delivery} · Revision allowance {revisions}')
      .replace('{planning}', String(item.used)).replace('{execution}', String(draft.steps.length))
      .replace('{review}', String(reviewRuns)).replace('{delivery}', String(localHandoff ? 0 : 1))
      .replace('{revisions}', String(Math.max(0, budget - minimum)))}</p>
    <p className="muted">{t(planningRuns === 0 ? 'First-pass delivery takes {minimum} runs. Up to {maximum} runs cover one revision per reviewed task. Provider charges follow your account, and one run can make multiple API requests.' : 'First-pass delivery takes {minimum} runs. Up to {maximum} runs cover one revision per reviewed task. Includes planning. Provider charges follow your account, and one run can make multiple API requests.')
      .replace('{minimum}', String(minimum)).replace('{maximum}', String(maximum))}</p>
    {incomplete && <p role="status">{t('Give every member a role and responsibilities before approval.')}</p>}
    <button className="button primary" type="submit" disabled={stopped || sending || incomplete || budget < minimum || budget > maximum}>{t("Approve team and budget")}</button>
  </form>;
}
