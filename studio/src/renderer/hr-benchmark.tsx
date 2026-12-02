import { useEffect, useId, useRef, useState } from 'react';
import type { Client, Command, Discovery, Project, Result } from '../shared/domain.js';
import { clientNames, realClients, type Provider } from '../shared/connections.js';
import { Connections } from './connections.js';
import {
  estimateHrCost, hrBenchmarks, hrCheckedOn, hrModels, hrPricesNeedReview, hrPriceReviewDays, hrSources, parseHrTokens,
  type HrBenchmark, type HrSource, type SweRanking,
} from '../shared/hr-catalog.js';
import { currentLocale, t } from './i18n.js';
import './hr-benchmark.css';

type Run = (command: Command) => Promise<Result | undefined>;
const clientForSource = (source: HrSource): Client | undefined =>
  source === 'openai' ? 'codex' : source === 'anthropic' ? 'claude' :
    source === 'deepseek' || source === 'glm' || source === 'qwen' || source === 'doubao' ? source : undefined;

export interface HireProps {
  project?: Project;
  check(client: Client, live?: boolean): Promise<void>;
  checking: Client | null;
  catalogs: Partial<Record<Client, Discovery>>;
  clear(provider: Provider): void;
}

export function HrBenchmarkEntry({ run, ...hire }: { run: Run } & HireProps) {
  const [open, setOpen] = useState(false);
  return <section className="settings-item">
    <div>
      <h2 className="hr-entry-title">{t('AI talent catalog')}</h2>
      <p>{t('Compare public model benchmarks and estimate API token costs.')}</p>
    </div>
    <button type="button" className="button" onClick={() => setOpen(true)}>{t('Compare models')}</button>
    {open && <HrBenchmarkDialog run={run} {...hire} close={() => setOpen(false)}/>}
  </section>;
}

export function HrBenchmarkDialog({ run, close, project, check = async () => {}, checking = null, catalogs = {}, clear = () => {} }: { run: Run; close: () => void } & Partial<HireProps>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const tokenHelpId = useId();
  const [benchmark, setBenchmark] = useState<HrBenchmark>('terminal');
  const [inputTokens, setInputTokens] = useState('100000');
  const [outputTokens, setOutputTokens] = useState('20000');
  const [harness, setHarness] = useState('');
  const [ranking, setRanking] = useState<SweRanking>();
  const [loading, setLoading] = useState(false);
  const [rankError, setRankError] = useState(false);
  const [sourceError, setSourceError] = useState(false);
  const [pending, setPending] = useState<{ id: string; name: string; client: Client }>();
  const [hireStatus, setHireStatus] = useState('');
  const [hiring, setHiring] = useState(false);
  const [connectedClient, setConnectedClient] = useState<Client>('codex');
  const [connectedModels, setConnectedModels] = useState<Discovery>();
  const [loadingModels, setLoadingModels] = useState(false);
  const hireLock = useRef(false);
  useEffect(() => { dialog.current?.showModal(); }, []);

  const input = parseHrTokens(inputTokens);
  const output = parseHrTokens(outputTokens);
  const invalid = input === undefined || output === undefined;
  const benchmarkInfo = hrBenchmarks[benchmark];
  const harnesses = [...new Set(hrModels.flatMap(model => model.results?.[benchmark]?.harness ?? []))].sort();
  const models = hrModels.filter(model => !harness || model.results?.[benchmark]?.harness === harness)
    .sort((a, b) => (b.results?.[benchmark]?.score ?? -1) - (a.results?.[benchmark]?.score ?? -1) || a.name.localeCompare(b.name));
  const priceFormat = new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: 3 });
  const estimateFormat = new Intl.NumberFormat(currentLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 8 });
  const checked = new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(hrCheckedOn));

  async function hire(candidate: { id: string; name: string; client: Client }) {
    if (hireLock.current || !project || project.demo || !window.aomDesktop) return;
    hireLock.current = true;
    setHiring(true);
    setHireStatus(t('Checking model availability…'));
    try {
      const discovery = await run({ op: 'discover', client: candidate.client }) as Discovery | undefined;
      if (!discovery) { setHireStatus(t('Could not check this connection. Please try again.')); return; }
      if (!discovery.ready || !discovery.models.some(model => model.id === candidate.id)) {
        setPending(candidate);
        setHireStatus(discovery.ready
          ? t('This exact model is not in the connection’s available models. Configure it or choose another model.')
          : discovery.detail);
        return;
      }
      const result = await run({ op: 'member', data: { project: project.id, name: '', role: t('AI team member'), autoNameLocale: currentLocale(),
        instructions: '', client: candidate.client, model: candidate.id, effort: '', canDelegate: false, lead: false, reportsTo: null } });
      if (result) { setPending(undefined); setHireStatus(t('{model} was added to {project}.').replace('{model}', candidate.name).replace('{project}', project.name)); }
      else setHireStatus(t('Could not add this member. Please try again.'));
    } finally { hireLock.current = false; setHiring(false); }
  }

  function sourceLink(source: HrSource, label: string) {
    return <a className="hr-source" href={hrSources[source]} target="_blank" rel="noreferrer" onClick={event => {
      if (!window.aomDesktop) return;
      event.preventDefault();
      setSourceError(false);
      void run({ op: 'hr-source', source }).then(result => setSourceError(result !== null));
    }}>{label}</a>;
  }

  return <dialog ref={dialog} className="editor hr-dialog" aria-labelledby={titleId} onClose={close}>
    <header className="editor-title">
      <h2 id={titleId}>{t('AI talent catalog')}</h2>
      <button type="button" className="button compact" onClick={() => dialog.current?.close()}>{t('Close')}</button>
    </header>
    <p className="muted">{t('Public sources checked {date}.').replace('{date}', checked)}</p>
    {sourceError && <p className="hr-warning" role="alert">{t('Could not open the source in your browser.')}</p>}
    <p className="muted">{!window.aomDesktop ? t('Hiring requires the desktop app; this browser is a simulation.') : !project ? t('Select a real project before hiring.') : project.demo ? t('Select a real project before hiring; this project is a simulation.') : t('Hiring into {project}.').replace('{project}', project.name)}</p>
    {hireStatus && <p role="status">{hireStatus}</p>}
    {pending && <div className="hr-connect">
      <div className="editor-title"><strong>{t('Connect to hire {model}').replace('{model}', pending.name)}</strong>
        <button type="button" className="button compact" onClick={() => setPending(undefined)}>{t('Cancel')}</button></div>
      <p className="muted">{t('Credentials stay in the connection flow and are never sent in chat.')}</p>
      <Connections key={`${pending.client}:${pending.id}`} run={run} check={check} checking={checking} catalogs={catalogs} clear={clear}
        initialClient={pending.client} targetModel={pending.id} onConfigured={() => void hire(pending)}/>
    </div>}
    {hrPricesNeedReview() && <p className="hr-warning" role="status">
      {t('These rates were last reviewed at least {days} days ago. Check the provider before relying on the estimate.')
        .replace('{days}', String(hrPriceReviewDays))}
    </p>}
    <details><summary>{t('Coding agent rankings')} · SWE-bench Verified</summary>
      <p>{t('Top ten checked systems by resolved issues. Each entry includes its agent and model.')} {sourceLink('swe', 'SWE-bench')}</p>
      <button type="button" className="button compact" disabled={loading} onClick={async () => {
        setLoading(true);
        setRankError(false);
        try {
          const result = await run({ op: 'hr-ranking' });
          if (result && 'fetchedAt' in result) setRanking(result);
          else setRankError(true);
        } catch { setRankError(true); } finally { setLoading(false); }
      }}>{t(loading ? 'Loading rankings…' : 'Refresh public rankings')}</button>
      {rankError && <p role="alert">{t('Could not refresh rankings. Check your connection or open the source.')}</p>}
      {ranking && <><p>{new Date(ranking.fetchedAt).toLocaleString(currentLocale())} · {ranking.count} {t('checked submissions')}</p>
        <ul>{ranking.rows.map((entry, index) => <li key={index}>{entry.name} · {entry.score}% · {entry.date}</li>)}</ul></>}
    </details>
    <div className="hr-fields">
      <label>{t('Role evidence')}
        <select value={benchmark} onChange={event => {
          setBenchmark(event.target.value === 'ale' ? 'ale' : 'terminal');
          setHarness('');
        }}>
          <option value="terminal">{t('Terminal engineering')}</option>
          <option value="ale">{t('Professional workflows')}</option>
        </select>
      </label>
      <label>{t('Benchmark harness')}
        <select value={harness} onChange={event => setHarness(event.target.value)}>
          <option value="">{t('All harnesses')}</option>
          {harnesses.map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
      <label>{t('Total input tokens')}
        <input inputMode="numeric" maxLength={10} value={inputTokens} aria-invalid={input === undefined}
          aria-describedby={tokenHelpId} onChange={event => setInputTokens(event.target.value)}/>
      </label>
      <label>{t('Total output tokens')}
        <input inputMode="numeric" maxLength={10} value={outputTokens} aria-invalid={output === undefined}
          aria-describedby={tokenHelpId} onChange={event => setOutputTokens(event.target.value)}/>
      </label>
    </div>
    <p id={tokenHelpId} className={invalid ? 'hr-warning' : 'muted'} aria-live="polite">
      {invalid ? t('Enter whole token counts between 0 and 1,000,000,000.') :
        t('Estimates multiply your total tokens by the listed uncached text rates, assuming each request falls within the stated tier.')}
    </p>
    <p className="muted">
      {t(benchmarkInfo.scope)} {t('Scores reflect the published model, harness, and effort. Harnesses and effort settings affect the result.')}
      {' '}{sourceLink(benchmark, benchmarkInfo.name)}
    </p>
    {window.aomDesktop && <details className="hr-connected-models"><summary>{t('Hire from a connected model catalog')}</summary>
      <p className="muted">{t('Load models from one connection. These entries have no benchmark or price in this catalog.')}</p>
      <div className="row row-wrap"><label>{t('Client')} <select disabled={loadingModels} value={connectedClient} onChange={event => {
        setConnectedClient(event.target.value as Client); setConnectedModels(undefined);
      }}>{realClients.map(client => <option key={client} value={client}>{t(clientNames[client])}</option>)}</select></label>
        <button type="button" className="button compact" disabled={loadingModels} onClick={async () => {
          setLoadingModels(true);
          try { setConnectedModels(await run({ op: 'discover', client: connectedClient }) as Discovery | undefined); }
          finally { setLoadingModels(false); }
        }}>{t(loadingModels ? 'Checking…' : 'Load available models')}</button></div>
      {connectedModels && <><p role="status">{connectedModels.detail}</p>
        <ul>{[...new Map(connectedModels.models.map(model => [model.id, model])).values()]
          .filter(model => !hrModels.some(entry => entry.id === model.id && entry.price && clientForSource(entry.price.source) === connectedClient))
          .map(model => <li key={model.id} className="hr-available-model">
          <span>{model.name} <small>{model.id}</small></span>
          <button type="button" className="button compact" disabled={hiring || !connectedModels.ready || !project || project.demo}
            onClick={() => void hire({ id: model.id, name: model.name, client: connectedClient })}>{t('Hire')}</button>
        </li>)}</ul></>}
    </details>}
    <div className="hr-table-scroll" role="region" aria-label={t('Model comparison')} tabIndex={0}>
      <table className="hr-table" aria-label={t('Model comparison')}>
        <thead><tr>
          <th scope="col">{t('Model')}</th>
          <th scope="col">{t('Benchmark result')}</th>
          <th scope="col">{t('Input / output per 1M tokens')}</th>
          <th scope="col">{t('API estimate')}</th>
          <th scope="col">{t('Hire')}</th>
        </tr></thead>
        <tbody>{models.map(model => {
          const result = model.results?.[benchmark];
          const price = model.price;
          return <tr key={model.id}>
            <th scope="row">{model.name}<small>{model.id}</small></th>
            <td>{result ? <>
              <strong>{result.score.toFixed(1)}%{result.margin !== undefined && ` ± ${result.margin.toFixed(1)}`}</strong>
              <small>{result.harness} · {result.effort ?? t('effort unspecified')}</small>
            </> : t('No result in catalog')}</td>
            <td>{price ? <>
              <strong>{price.currency} {priceFormat.format(price.input)} / {priceFormat.format(price.output)}</strong>
              <small>{t(price.scope)}</small>
              {sourceLink(price.source, t('Provider rates'))}
            </> : t('No rate in catalog')}</td>
            <td>{price && input !== undefined && output !== undefined
              ? <strong>{price.currency} {estimateFormat.format(estimateHrCost(price, input, output))}</strong>
              : '—'}</td>
            <td><button type="button" className="button compact" disabled={hiring || !window.aomDesktop || !project || project.demo || !price}
              onClick={() => { const client = price && clientForSource(price.source); if (client) void hire({ id: model.id, name: model.name, client }); }}>{t('Hire')}</button></td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    <p className="muted">{t('API estimates exclude subscriptions, cache fees and discounts, tool charges, and taxes. Confirm access and rates for your own account.')}</p>
  </dialog>;
}
