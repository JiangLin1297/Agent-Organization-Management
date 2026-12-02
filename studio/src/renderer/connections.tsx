import { Icon } from './icons.js';
import { t } from './i18n.js';
import { useEffect, useRef, useState } from 'react';
import type { Client, Command, ConnectionState, Discovery, Result } from '../shared/domain.js';
import { clientNames, providerNames, providers, providerProfiles, type Provider } from '../shared/connections.js';

type Run = (command: Command) => Promise<Result | undefined>;

interface Props {
  run: Run;
  check(client: Client, live?: boolean): Promise<void>;
  checking: Client | null;
  catalogs: Partial<Record<Client, Discovery>>;
  clear(provider: Provider): void;
  initialClient?: Client;
  targetModel?: string;
  onConfigured?: () => void;
}

export function Connections({ run, check, checking, catalogs, clear, initialClient, targetModel, onConfigured }: Props) {
  const [selected, setSelected] = useState<Client>(initialClient ?? 'codex');
  const notified = useRef(false);
  const onConfiguredRef = useRef(onConfigured);
  onConfiguredRef.current = onConfigured;
  const [codex, setCodex] = useState<ConnectionState>();
  const [starting, setStarting] = useState(false);
  const state = codex?.state;
  const codexCatalog = catalogs.codex;
  const waiting = state === 'waiting';

  useEffect(() => {
    if (selected === 'codex' && (state === 'idle' || state === 'connected')) void check('codex');
  }, [check, selected, state]);
  useEffect(() => {
    if (selected === 'codex' && state === 'connected' && onConfiguredRef.current && !notified.current) {
      notified.current = true; onConfiguredRef.current();
    }
  }, [selected, state]);
  useEffect(() => {
    if (selected !== 'codex') return;
    let current = true;
    const refresh = () => {
      void run({ op: 'codex-connect-status' }).then(value => {
        if (current && value) setCodex(value as ConnectionState);
      });
    };
    refresh();
    const timer = setInterval(refresh, 1_000);
    return () => { current = false; clearInterval(timer); };
  }, [run, selected]);

  async function connect() {
    setStarting(true);
    const result = await run({ op: 'codex-connect' });
    if (result) setCodex(result as ConnectionState);
    setStarting(false);
  }

  return <div className="connections-panel">
    <div className="connections-heading"><h2>{t('Client connections')}</h2>
      <p>{t('Connect accounts and choose which models your team can use.')}</p></div>
    {!initialClient && <label className="connection-picker">{t('Choose a provider')}
      <select value={selected} onChange={event => setSelected(event.target.value as Client)}>
        <option value="codex">{clientNames.codex}</option><option value="claude">{clientNames.claude}</option>
        {providers.map(provider => <option key={provider} value={provider}>{providerNames[provider]}</option>)}
      </select></label>}
    {selected === 'codex' && <section className="settings-item connection-card">
      <h3>{clientNames.codex}</h3>
      <div role="status">
        {waiting ? <p>{t(codex?.detail ?? 'Starting Codex authorization…')}</p>
          : checking === 'codex' || !codex ? <p>{t('Checking Codex connection…')}</p>
            : codexCatalog?.ready ? <p><strong>{t('Codex connected')}</strong> ·
              {' '}{t('{count} models available').replace('{count}', String(codexCatalog.models.length))}</p>
              : <p>{t(state === 'failed' ? codex.detail : codexCatalog?.detail ?? codex.detail)}</p>}
        {waiting && codexCatalog?.ready && <p>{t('An existing Codex connection is available.')}</p>}
      </div>
      <div className="row row-wrap">
        {waiting
          ? <button className="button" onClick={() => void run({ op: 'codex-cancel-connect' }).then(result => result && setCodex(result as ConnectionState))}>{t('Cancel sign-in')}</button>
          : !codexCatalog?.ready && <button className="button primary" disabled={starting || checking === 'codex'}
            onClick={() => void connect()}>{t('Sign in with ChatGPT')}</button>}
        <button className="button" disabled={checking !== null || starting}
          onClick={() => void check('codex')}>{t('Check Codex connection')}</button>
      </div>
    </section>}
    {providers.filter(provider => provider === selected).map(provider => <ProviderCard key={provider} provider={provider}
      run={run} check={check} checking={checking} catalogs={catalogs} clear={clear} targetModel={targetModel} onConfigured={onConfigured}/>)}
    {selected === 'claude' && <section className="settings-item connection-card">
      <h3>{clientNames.claude}</h3><p>{t("Use a locally configured Anthropic-supported account.")}</p>
      <div className="row"><button className="button" disabled={checking !== null} onClick={() => void check('claude').then(() => onConfigured?.())}>{t("Check native Claude")}</button></div>
      <p>{catalogs.claude?.detail}</p>
    </section>}
  </div>;
}

function ProviderCard({ provider, run, check, checking, catalogs, clear, targetModel, onConfigured }: Props & { provider: Provider }) {
  const [key, setKey] = useState('');
  const [model, setModel] = useState<string>(targetModel ?? providerProfiles[provider].defaultModel);
  const [models, setModels] = useState('');
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:9999');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const claude = provider === 'deepseek' || provider === 'glm' ? `claude-${provider}` as const : undefined;

  async function save() {
    setSaving(true);
    const result = await run({ op: 'save-provider', provider, key, model, additionalModels: models.split(',').map(id => id.trim()).filter(Boolean), ...(provider === 'a2a' ? { endpoint } : {}) });
    if (result) {
      setKey('');
      clear(provider);
      setStatus((result as ConnectionState).detail);
      onConfigured?.();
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
    <header className="provider-heading">
      <span className="provider-symbol"><Icon name={provider === 'a2a' ? 'team' : 'key'} size={18}/></span>
      <div><h3>{providerNames[provider]}</h3><p>{t(provider === 'a2a' ? 'Local agent' : 'API connection')}</p></div>
      {catalogs[provider]?.ready && <span className="provider-ready"><Icon name="check" size={14}/>{t('Connection available')}</span>}
    </header>
    <form className="connection-form" onSubmit={event => { event.preventDefault(); event.stopPropagation(); void save(); }}>
      <div className="form-grid provider-fields">
        <label>{provider === 'a2a' ? 'Bearer token (optional)' : t("Provider API key")}<input required={provider !== 'a2a'} type="password" aria-label={`${providerNames[provider]} API key`} autoComplete="off" maxLength={1024}
          value={key} onChange={event => setKey(event.target.value)}/></label>
        <label>{provider === 'a2a' ? 'Agent label' : t("Model or endpoint ID")}<input required value={model} maxLength={120}
          aria-label={`${providerNames[provider]} model`} onChange={event => setModel(event.target.value)}/></label>
      </div>
      {provider === 'a2a' && <label>Local A2A JSON-RPC endpoint<input required value={endpoint} onChange={event => setEndpoint(event.target.value)} /></label>}
      {provider === 'a2a' && <p>Text-only A2A v0.3 JSON-RPC. The agent receives task text and text attachments; it cannot call AOM tools. Only one loopback HTTP agent connection is supported.</p>}
      {provider !== 'a2a' && <label>{t("Other model IDs, separated by commas")}<input value={models} maxLength={1450}
        onChange={event => setModels(event.target.value)}/></label>}
      <div className="row row-wrap connection-save">
        <button className="button primary" disabled={saving} type="submit">{t(saving ? 'Saving connection…' : 'Save connection')}</button>
        <button className="text-button" type="button" disabled={saving} onClick={() => void forget()}>{t("Forget saved connection")}</button>
      </div>
    </form>
    <div className="connection-test"><div className="row row-wrap">
      <button className="button compact" disabled={checking !== null} onClick={() => void check(provider, true)}>{provider === 'a2a' ? 'Test agent' : t("Test direct API")}</button>
      {claude && <button className="button compact" disabled={checking !== null} onClick={() => void check(claude, true)}>{t("Test through Claude Code")}</button>}
    </div>
    <p className="muted">{t("A test sends one short request and may use provider quota.")}</p></div>
    {status && <p role="status">{t(status)}</p>}
    {catalogs[provider] && <p>{t("Direct API ·")} {catalogs[provider].detail}</p>}
    {claude && catalogs[claude] && <p>{t("Claude Code ·")} {catalogs[claude].detail}</p>}
  </section>;
}
