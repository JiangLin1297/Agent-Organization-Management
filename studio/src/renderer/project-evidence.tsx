import { useId } from 'react';
import type { EvidenceTask } from '../shared/domain.js';
import { projectEvidence, summarizeEvidence, type EvidenceCase } from '../shared/project-evidence.js';
import { orgTemplates } from '../shared/org-template.js';
import type { ProjectRun } from '../shared/project-run.js';
import { currentLocale, t } from './i18n.js';
import './project-evidence.css';

function originName(origin: EvidenceCase['origin']) {
  if (origin === 'unknown') return t('Workflow source unavailable');
  if (origin === 'custom') return t('Custom workflow');
  return t(orgTemplates[origin].title);
}

const statuses = {
  approval: 'Waiting for approval', planning: 'Drafting organization', running: 'In progress',
  delivered: 'Delivered', blocked: 'Needs attention', cancelled: 'Cancelled',
};

function EvidenceTotals({ cases }: { cases: EvidenceCase[] }) {
  const total = summarizeEvidence(cases);
  const assessed = total.accepted + total.returned;
  const number = new Intl.NumberFormat(currentLocale());
  return <>
    <dl className="evidence-metrics">
      <div><dt>{t('Deliveries / workflows')}</dt><dd>{total.delivered} / {cases.length}</dd></div>
      <div><dt>{t('Agent runs started')}</dt><dd>{total.starts}{total.unknownStarts > 0 && <> · {t('{count} unknown').replace('{count}', String(total.unknownStarts))}</>}</dd></div>
      <div><dt>{t('Reported input / output tokens')}</dt><dd>{total.metered ? `${number.format(total.input)} / ${number.format(total.output)}` : t('Unavailable')}</dd></div>
      <div><dt>{t('Runs with token reports')}</dt><dd>{total.metered} / {total.starts}</dd></div>
      <div><dt>{t('Steps with independent verdicts / steps')}</dt><dd>{total.reviewedSteps} / {total.steps}</dd></div>
      <div><dt>{t('Steps assigned independent review')}</dt><dd>{total.plannedReviews}</dd></div>
      <div><dt>{t('Review returns / completed revisions')}</dt><dd>{total.reviewReturns} / {total.revisions}</dd></div>
      <div><dt>{t('Human acceptances / assessed deliveries')}</dt><dd>{total.accepted} / {assessed}</dd></div>
      <div><dt>{t('Human requests for changes / awaiting assessment')}</dt><dd>{total.returned} / {total.delivered - assessed}</dd></div>
    </dl>
    {assessed < 5 && <p className="evidence-sample muted">{t('Small sample · Fewer than 5 deliveries assessed by a person.')}</p>}
  </>;
}

export function ProjectEvidence({ runs, tasks, incomplete = false }: { runs: readonly ProjectRun[]; tasks: readonly EvidenceTask[]; incomplete?: boolean }) {
  const title = useId();
  const cases = projectEvidence(runs, tasks);
  const origins = ['simple', 'standard', 'complex', 'custom', 'unknown'] as const;
  const number = new Intl.NumberFormat(currentLocale());
  return <section className="project-evidence" aria-labelledby={title}>
    <h2 id={title}>{t('Organization evidence')}</h2>
    {incomplete && <p className="muted">{t('Some conversation records are still loading or unavailable. Counts may be incomplete.')}</p>}
    {cases.length === 0 ? <p className="muted">{t('Project runs, review outcomes, and delivery decisions will appear here as they are recorded.')}</p> : <>
      <p className="muted">{t('From recorded project activity. An agent run can make multiple API requests. Token totals cover reported usage only.')}</p>
      <EvidenceTotals cases={cases}/>
      <details>
        <summary>{t('Compare by template')}</summary>
        <p className="muted">{t('Template groups include edited plans and repeated workflows. Compare cases with similar goals and risks, and use the same acceptance criteria to assess both deliveries. The totals alone cannot establish what caused a difference.')}</p>
        {origins.map(origin => {
          const group = cases.filter(item => item.origin === origin);
          return group.length > 0 && <section className="evidence-group" key={origin}>
            <h3>{originName(origin)}</h3><EvidenceTotals cases={group}/>
          </section>;
        })}
      </details>
      <details>
        <summary>{t('Workflow records and returned feedback')}</summary>
        <div className="evidence-records">{cases.map(item => <details key={item.run.id}>
          <summary>{item.run.goal}</summary>
          <p className="muted">{originName(item.origin)} · {t(statuses[item.run.status])} · {new Date(item.run.created).toLocaleDateString(currentLocale())}</p>
          {item.run.plan && <p>{t('{roles} roles · {reviewed} of {steps} steps assigned independent review')
            .replace('{roles}', String(item.run.plan.members.length)).replace('{reviewed}', String(item.plannedReviews)).replace('{steps}', String(item.steps))}</p>}
          <p>{t('Agent runs started')} {item.starts}{item.unknownStarts > 0 && <> · {t('{count} unknown').replace('{count}', String(item.unknownStarts))}</>}
            {item.metered > 0 && <> · {t('Reported input / output tokens')} {number.format(item.input)} / {number.format(item.output)}</>}</p>
          <p>{t('Steps with independent verdicts / steps')} {item.reviewedSteps} / {item.steps}</p>
          {item.run.status === 'delivered' && <p>{t(item.assessment?.decision === 'accepted' ? 'Accepted' : item.assessment ? 'Changes requested' : 'Awaiting human assessment')}
            {item.assessment?.feedback && <> · {item.assessment.feedback}</>}</p>}
          {item.run.deliveryActions?.slice(0, -1).some(action => action.decision === 'changes-requested') && <ul>
            {item.run.deliveryActions.slice(0, -1).map((action, index) => action.decision === 'changes-requested' && <li key={index}>
              {t('Earlier human request for changes')}{action.feedback && <> · {action.feedback}</>}
            </li>)}
          </ul>}
          {item.reviews.some(review => review.decision === 'revise') && <ul>{item.reviews.filter(review => review.decision === 'revise').map(review => <li key={review.id}>
            <strong>{item.run.plan?.steps.find(step => step.key === review.step)?.title ?? t('Independent review')}</strong> · {review.feedback}
          </li>)}</ul>}
        </details>)}</div>
      </details>
    </>}
  </section>;
}
