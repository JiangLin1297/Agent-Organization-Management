import { useEffect, useRef, useState } from 'react';
import type { Command, Result, Task } from '../shared/domain.js';
import { clientNames } from '../shared/connections.js';
import { fullBudget, minimumRuns } from '../shared/project-budget.js';
import type { Candidate, ProjectPlan, ProjectRun } from '../shared/project-run.js';

type Run = (command: Command) => Promise<Result | undefined>;
const label = (candidate: Candidate) => `${clientNames[candidate.client]} · ${candidate.label}`;
const phases = {
  planning: 'Drafting organization', approval: 'Waiting for approval', running: 'In progress',
  delivered: 'Delivered', blocked: 'Needs attention', cancelled: 'Cancelled',
};

export function ChoosePlanner({ conversation, goal, run, close, started }: {
  conversation: string; goal: string; run: Run; close(): void; started(): void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [candidates, setCandidates] = useState<Candidate[]>();
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    modal.current?.showModal();
    let live = true;
    void run({ op: 'project-options', conversation }).then(value => {
      if (!live) return;
      const options = (value as { candidates: Candidate[] } | undefined)?.candidates ?? [];
      setCandidates(options);
      setSelected(options[0]?.key ?? '');
    });
    return () => { live = false; };
  }, [conversation, run]);
  return <dialog ref={modal} className="editor" aria-label="Plan project" onCancel={close}>
    <form onSubmit={event => {
      event.preventDefault();
      const planner = candidates?.find(candidate => candidate.key === selected);
      if (!planner || saving) return;
      setSaving(true);
      setFailed(false);
      void run({ op: 'plan-project', conversation, goal, client: planner.client, model: planner.model })
        .then(value => value === null ? started() : setFailed(true)).finally(() => setSaving(false));
    }}>
      <h2>Plan project</h2>
      {!candidates ? <p role="status">Checking available connections…</p> : candidates.length === 0
        ? <p role="status">Connect a model in Settings to plan this project.</p>
        : <label>Planning model<select value={selected} onChange={event => setSelected(event.target.value)}>
          {candidates.map(candidate => <option key={candidate.key} value={candidate.key}>{label(candidate)}</option>)}
        </select></label>}
      <p className="muted">Drafting authorizes one agent run. You approve the team and execution budget before anyone starts work.</p>
      {failed && <p role="alert">The proposal could not start. Close this dialog to see details.</p>}
      <div className="editor-footer row-wrap">
        <button type="button" className="button" onClick={close} disabled={saving}>Close</button>
        <button className="button primary" type="submit" disabled={!selected || saving}>Draft organization</button>
      </div>
    </form>
  </dialog>;
}

export function OrganizationChart({ plan, candidates, members, present, activity }: {
  plan: ProjectPlan; candidates: Candidate[]; members?: Record<string, string>; present?: string[]; activity?: string[];
}) {
  function branch(key: string, path: string[]) {
    const member = plan.members.find(person => person.key === key);
    if (!member || path.includes(key)) return null;
    const candidate = candidates.find(item => item.key === member.candidate);
    const children = plan.members.filter(person => person.reportsTo === key);
    const available = !members || !present || present.includes(members[key]);
    return <li key={member.key}>
      <details className="org-person">
        <summary><strong>{member.name}</strong><span>{member.role}</span>
          {candidate && <small>{label(candidate)}</small>}
          {!available ? <small>Removed from roster</small> : members && activity?.includes(members[key]) && <small>Working</small>}
        </summary>
        <p>{member.rationale}</p><p>{member.instructions}</p>
      </details>
      {children.length > 0 && <ul>{children.map(person => branch(person.key, [...path, key]))}</ul>}
    </li>;
  }
  return <ul className="org-chart" aria-label="Organization chart">{branch(plan.manager, [])}</ul>;
}

function Tasks({ plan, tasks }: { plan: ProjectPlan; tasks: Task[] }) {
  return <ol className="work-steps" aria-label="Task dependencies">
    {plan.steps.map(step => {
      const worker = plan.members.find(member => member.key === step.assignee);
      const reviewer = plan.members.find(member => member.key === step.reviewer);
      const current = tasks.filter(task => task.flow?.step === step.key);
      return <li key={step.key}>
        <strong>{step.title}</strong><p>{worker?.name}{reviewer ? ` · Review by ${reviewer.name}` : ''}</p>
        {step.dependsOn.length > 0 && <small>After {step.dependsOn.map(key => plan.steps.find(item => item.key === key)?.title).join(', ')}</small>}
        <details><summary>Brief and acceptance</summary><p>{step.brief}</p><p>{step.acceptance}</p></details>
        {current.map(task => <details key={task.id}>
          <summary>{task.flow?.stage === 'review' ? 'Independent review' : task.flow?.revision ? 'Revision' : 'Execution'} · {task.status}</summary>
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
    return `${review.decision === 'pass' ? 'Passed' : 'Changes requested'} · ${review.feedback}`;
  } catch { return task.result; }
}

export function ProjectRunCard({ item, tasks, stopped, run }: { item: ProjectRun; tasks: Task[]; stopped: boolean; run: Run }) {
  const belongs = tasks.filter(task => task.flow?.run === item.id);
  const usage = belongs.reduce((sum, task) => ({
    input: sum.input + (task.usage?.input ?? 0), output: sum.output + (task.usage?.output ?? 0),
  }), { input: 0, output: 0 });
  const observed = belongs.filter(task => task.usage).length;
  const cancel = ['planning', 'approval', 'running'].includes(item.status);
  return <section className="project-work" aria-label="Project delivery">
    <div className="work-title"><h3>{phases[item.status]}</h3><span>{item.used}{item.budget ? ` / ${item.budget}` : ''} agent {item.used === 1 && !item.budget ? 'run' : 'runs'}</span></div>
    <p>{item.goal}</p>
    {item.error && <p role="status">{item.error}</p>}
    {item.plan && item.status === 'approval' && <ApprovePlan key={item.id} item={item} plan={item.plan} stopped={stopped} run={run}/>}
    {item.plan && item.status !== 'approval' && <details className="work-details">
      <summary>Organization and task history</summary>
      <OrganizationChart plan={item.plan} candidates={item.candidates}/>
      <Tasks plan={item.plan} tasks={belongs}/>
    </details>}
    {observed > 0 && <small>Reported tokens · {usage.input.toLocaleString()} input · {usage.output.toLocaleString()} output · {observed} metered runs</small>}
    {cancel && <button className="text-button" onClick={() => void run({
      op: 'cancel-project', conversation: item.conversation, run: item.id,
    })}>Cancel project run</button>}
  </section>;
}

function ApprovePlan({ item, plan, stopped, run }: { item: ProjectRun; plan: ProjectPlan; stopped: boolean; run: Run }) {
  const [draft, setDraft] = useState(plan);
  const minimum = minimumRuns(draft);
  const maximum = fullBudget(draft);
  const [budget, setBudget] = useState(maximum);
  const [sending, setSending] = useState(false);
  return <form className="work-approval" onSubmit={event => {
    event.preventDefault();
    setSending(true);
    void run({ op: 'approve-project', conversation: item.conversation, run: item.id, plan: draft, budget })
      .finally(() => setSending(false));
  }}>
    <h4>Organization</h4>
    <OrganizationChart plan={draft} candidates={item.candidates}/>
    <details><summary>Change model assignments</summary>
      {draft.members.map(member => <label key={member.key} className="work-model">{member.name}
        <select value={member.candidate} onChange={event => {
          const candidate = event.target.value;
          setDraft(previous => ({ ...previous, members: previous.members.map(person =>
            person.key === member.key ? { ...person, candidate } : person) }));
        }}>
          {item.candidates.map(candidate => <option key={candidate.key} value={candidate.key}>{label(candidate)}</option>)}
        </select>
      </label>)}
    </details>
    <h4>Tasks and acceptance</h4><Tasks plan={draft} tasks={[]}/>
    <label>Agent-run budget <input type="number" value={budget || ''} required min={minimum} max={maximum}
      onChange={event => setBudget(Number(event.target.value))}/></label>
    <p className="muted">{minimum} runs for first-pass delivery · up to {maximum} with one revision per reviewed task. Includes planning. Provider charges follow your account; one run can make multiple API requests.</p>
    <button className="button primary" type="submit" disabled={stopped || sending || budget < minimum || budget > maximum}>Approve team and budget</button>
  </form>;
}
