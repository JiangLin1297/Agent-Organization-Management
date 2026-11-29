import { useEffect, useState } from 'react';
import type { Client, Command, ConnectionState, Discovery, Result } from '../shared/domain.js';
import { clientNames, providerNames, providers, providerProfiles, type Provider } from '../shared/connections.js';

type Run = (command: Command) => Promise<Result | undefined>;

interface Props {
  run: Run;
  check(client: Client, live?: boolean): Promise<void>;
  checking: Client | null;
  catalogs: Partial<Record<Client, Discovery>>;
  clear(provider: Provider): void;
}

export function Connections({ run, check, checking, catalogs, clear }: Props) {
  const [codex, setCodex] = useState<ConnectionState>();
  const [starting, setStarting] = useState(false);
  useEffect(() => {
    let current = true;
    const refresh = () => {
      void run({ op: 'codex-connect-status' }).then(value => {
        if (current && value) setCodex(value as ConnectionState);
      });
    };
    refresh();
    const timer = setInterval(refresh, 1_000);
    return () => { current = false; clearInterval(timer); };
  }, [run]);

  async function connect() {
    setStarting(true);
    const result = await run({ op: 'codex-connect' });
    if (result) setCodex(result as ConnectionState);
    setStarting(false);
  }

  return <>
    <h2>Client connections</h2>
    <section className="settings-item connection-card">
      <h3>{clientNames.codex}</h3>
      <p>{codex?.detail ?? 'Connect a local Codex CLI using ChatGPT authorization.'}</p>
      <p>{catalogs.codex?.detail}</p>
      <div className="row row-wrap">
        {codex?.state === 'waiting'
          ? <button className="button" onClick={() => void run({ op: 'codex-cancel-connect' }).then(result => result && setCodex(result as ConnectionState))}>Cancel sign-in</button>
          : <button className="button primary" disabled={starting} onClick={() => void connect()}>Sign in with ChatGPT</button>}
        <button className="button" disabled={checking !== null || codex?.state === 'waiting'} onClick={() => void check('codex')}>Check Codex connection</button>
      </div>
    </section>
    {providers.map(provider => <ProviderCard key={provider} provider={provider}
      run={run} check={check} checking={checking} catalogs={catalogs} clear={clear}/>)}
    <section className="settings-item connection-card">
      <h3>{clientNames.claude}</h3><p>Use a locally configured Anthropic-supported account.</p>
      <div className="row"><button className="button" disabled={checking !== null} onClick={() => void check('claude')}>Check native Claude</button></div>
      <p>{catalogs.claude?.detail}</p>
    </section>
    <section className="settings-item"><div><h3>Doubao Work and Feishu</h3><p>Enterprise collaboration connector unavailable. The Doubao model above uses Volcano Ark.</p></div></section>
  </>;
}

function ProviderCard({ provider, run, check, checking, catalogs, clear }: Props & { provider: Provider }) {
  const [key, setKey] = useState('');
  const [model, setModel] = useState<string>(providerProfiles[provider].defaultModel);
  const [models, setModels] = useState('');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const claude = provider === 'deepseek' || provider === 'glm' ? `claude-${provider}` as const : undefined;

  async function save() {
    setSaving(true);
    const result = await run({ op: 'save-provider', provider, key, model, additionalModels: models.split(',').map(id => id.trim()).filter(Boolean) });
    if (result) {
      setKey('');
      clear(provider);
      setStatus((result as ConnectionState).detail);
    }
    setSaving(false);
  }

  async function forget() {
    if (await run({ op: 'forget-provider', provider }) === null) {
      clear(provider);
      setStatus('Local credential removed.');
    }
  }

  return <section className="settings-item connection-card" aria-label={providerNames[provider]}>
    <h3>{providerNames[provider]}</h3>
    <form className="connection-form" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="form-grid">
        <label>Provider API key<input required type="password" aria-label={`${providerNames[provider]} API key`} autoComplete="off" maxLength={1024}
          value={key} onChange={event => setKey(event.target.value)}/></label>
        <label>Model or endpoint ID<input required value={model} maxLength={120}
          aria-label={`${providerNames[provider]} model`} onChange={event => setModel(event.target.value)}/></label>
      </div>
      <label>Other model IDs, separated by commas<input value={models} maxLength={1450}
        onChange={event => setModels(event.target.value)}/></label>
      <div className="row row-wrap">
        <button className="button" disabled={saving} type="submit">Save connection</button>
        <button className="text-button" type="button" disabled={saving} onClick={() => void forget()}>Forget saved connection</button>
      </div>
    </form>
    <div className="row row-wrap">
      <button className="button compact" disabled={checking !== null} onClick={() => void check(provider, true)}>Test direct API</button>
      {claude && <button className="button compact" disabled={checking !== null} onClick={() => void check(claude, true)}>Test through Claude Code</button>}
    </div>
    <p className="muted">A test sends one short request and may use provider quota.</p>
    {status && <p role="status">{status}</p>}
    {catalogs[provider] && <p>Direct API · {catalogs[provider].detail}</p>}
    {claude && catalogs[claude] && <p>Claude Code · {catalogs[claude].detail}</p>}
  </section>;
}
