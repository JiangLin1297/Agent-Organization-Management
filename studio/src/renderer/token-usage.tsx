import type { Task } from '../shared/domain.js';
import { Icon } from './icons.js';
import { currentLocale, t } from './i18n.js';

export function TokenUsageBadge({ tasks, total = false }: { tasks: readonly Task[]; total?: boolean }) {
  const reported = tasks.flatMap(task => task.usage ? [task.usage] : []);
  const usage = reported.reduce<{ input: number; output: number; cached: number }>((sum, item) => ({
    input: sum.input + item.input, output: sum.output + item.output,
    cached: sum.cached + (item.cachedInput ?? 0),
  }), { input: 0, output: 0, cached: 0 });
  const format = new Intl.NumberFormat(currentLocale());
  const label = total ? t('Conversation token usage') : t('Reply token usage');
  return <details className={`token-usage ${total ? 'token-usage-total' : ''}`}>
    <summary aria-label={label}><Icon name="usage" size={15}/><span>
      {reported.length ? `${format.format(usage.input + usage.output)} ${t('Tokens')}` : t('Usage unavailable')}
    </span></summary>
    <div className="token-breakdown">
      <strong>{label}</strong>
      {reported.length > 0 && <dl>
        <dt>{t('Input tokens')}</dt><dd>{format.format(usage.input)}</dd>
        <dt>{t('Output tokens')}</dt><dd>{format.format(usage.output)}</dd>
        {reported.some(item => item.cachedInput !== undefined) && <>
          <dt>{t('Cached input included above')}</dt><dd>{format.format(usage.cached)}</dd>
        </>}
      </dl>}
      <small>{t('{reported}/{total} runs reported usage').replace('{reported}', format.format(reported.length)).replace('{total}', format.format(tasks.length))}</small>
    </div>
  </details>;
}
