import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {
  Artifact, Client, Command, Conversation, DesktopApi, Discovery, Member, MemberInput, Message, Project, Result, Snapshot, Task,
} from '../shared/domain.js';
import { clientNames as clients, realClients, type Provider } from '../shared/connections.js';
import { Connections } from './connections.js';
import { ChoosePlanner, OrganizationChart, ProjectRunCard } from './project-work.js';
import { BriefReview } from './briefing.js';
import { Icon, Mark } from './icons.js';
import './style.css';

declare global { interface Window { aom: DesktopApi } }

const empty: Snapshot = { organizations: [], projects: [], conversations: [], members: [], tasks: [],
  messages: [], projectRuns: [], approvals: [], artifacts: [], stopped: false, activity: [], streams: [] };
type Page = 'chat' | 'organization' | 'settings';
type Run = (command: Command) => Promise<Result | undefined>;

function IconButton({ name, label, onClick, className = '', disabled = false }: {
  name: string; label: string; onClick: () => void; className?: string; disabled?: boolean;
}) {
  return <button type="button" className={`icon-button ${className}`} title={label} aria-label={label} onClick={onClick} disabled={disabled}><Icon name={name}/></button>;
}

function Avatar({ name, user = false }: { name: string; user?: boolean }) {
  const initials = name.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  return <span className={`avatar ${user ? 'user-avatar' : ''}`}>{initials}</span>;
}

function Copy({ text }: { text: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  return <IconButton name={status === 'copied' ? 'check' : 'copy'}
    label={status === 'copied' ? 'Copied' : status === 'failed' ? 'Copy failed, retry' : 'Copy text'} onClick={() => {
      void window.aom.run({ op: 'copy', text }).then(result => setStatus(result.ok ? 'copied' : 'failed'), () => setStatus('failed'));
    }}/>;
}

function RichText({ text }: { text: string }) {
  return <Markdown remarkPlugins={[remarkGfm]} components={{
    a: ({ children, href }) => <span className="source-link" title={href}>{children}</span>,
    img: ({ alt }) => <span>{alt}</span>,
    pre: ({ children }) => <div className="code-block"><Copy text={String(
      React.isValidElement<{ children?: React.ReactNode }>(children) ? children.props.children ?? '' : children ?? '',
    ).trimEnd()}/><pre>{children}</pre></div>,
  }}>{text}</Markdown>;
}

function TranscriptMessage({ message, artifacts, run }: { message: Message; artifacts: Artifact[]; run: Run }) {
  const agent = message.kind !== 'user';
  if (message.kind === 'dispatch' || message.kind === 'progress') {
    return <article className="event-row"><Icon name={message.kind === 'dispatch' ? 'arrow' : 'chat'} size={15}/>
      <div><strong>{message.sender}</strong> {message.kind === 'dispatch' ? <>assigned work to <strong>{message.recipient}</strong></> : 'reported progress'}
        <p>{message.text}</p></div></article>;
  }
  return <article className={`message ${agent ? 'agent-message' : 'your-message'} ${message.kind === 'error' ? 'error-message' : ''}`}>
    <Avatar name={message.sender} user={!agent}/>
    <div className="message-content">
      <header><strong>{message.sender}</strong>
        {message.recipient && <span>to {message.recipient}</span>}{message.private && <span>Private turn</span>}
        {message.kind === 'result' && <span>Task result</span>}</header>
      <div className="rich"><RichText text={message.text}/></div>
      {message.attachments?.map(id => {
        const artifact = artifacts.find(item => item.id === id);
        return artifact && <button key={id} className="file-chip" onClick={() => void run({ op: 'artifact', conversation: message.conversation, id })}>
          <Icon name="download" size={15}/>{artifact.name}</button>;
      })}
      {agent && message.kind !== 'error' && <Copy text={message.text}/>}
    </div>
  </article>;
}

function App() {
  const [data, setData] = useState(empty);
  const [page, setPage] = useState<Page>('chat');
  const [projectId, setProjectId] = useState(localStorage.getItem('project') ?? '');
  const [conversationId, setConversationId] = useState(localStorage.getItem('conversation') ?? '');
  const [left, setLeft] = useState(() => innerWidth >= 740);
  const [right, setRight] = useState(() => innerWidth >= 1050);
  const [theme, setTheme] = useState(localStorage.getItem('theme') ?? 'light');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [setup, setSetup] = useState(false);
  const [catalogs, setCatalogs] = useState<Partial<Record<Client, Discovery>>>({});
  const [checking, setChecking] = useState<Client | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const project = data.projects.find(item => item.id === projectId);
  const conversation = data.conversations.find(item => item.id === conversationId && item.project === projectId);
  const roster = data.members.filter(item => item.project === projectId);
  const projectRuns = data.projectRuns.filter(item => item.project === projectId);
  const latestTeam = projectRuns.findLast(item => item.plan && item.members);
  const projectActive = projectRuns.some(item => ['planning', 'approval', 'running'].includes(item.status));
  const busy = data.activity.length > 0 || data.tasks.some(item => item.status === 'queued');

  const run: Run = useCallback(async command => {
    try {
      const result = await window.aom.run(command);
      if (!result.ok) throw new Error(result.error);
      return result.value;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Studio could not complete the operation.');
    }
  }, []);

  useEffect(() => {
    let current = true;
    let refreshing = false;
    let pending = false;
    const refresh = async () => {
      if (refreshing) { pending = true; return; }
      refreshing = true;
      do {
        pending = false;
        const snapshot = await run({ op: 'snapshot', conversation: conversationId || undefined }) as Snapshot | undefined;
        if (current && snapshot) { setData(snapshot); setReady(true); }
      } while (current && pending);
      refreshing = false;
    };
    void refresh();
    const release = window.aom.subscribe(() => void refresh());
    return () => { current = false; release(); };
  }, [conversationId, run]);

  useEffect(() => {
    if (!ready) return;
    const selected = data.projects.find(item => item.id === projectId) ?? data.projects[0];
    if (!selected) return;
    if (selected.id !== projectId) setProjectId(selected.id);
    const threads = data.conversations.filter(item => item.project === selected.id);
    if (!threads.some(item => item.id === conversationId)) setConversationId(threads.at(-1)?.id ?? '');
  }, [data.projects, data.conversations, ready, projectId, conversationId]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);
  useEffect(() => { localStorage.setItem('project', projectId); }, [projectId]);
  useEffect(() => { localStorage.setItem('conversation', conversationId); follow.current = true; }, [conversationId]);
  useEffect(() => {
    if (scroll.current && follow.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [data.messages, data.streams, page]);

  async function discover(client: Client, live = false) {
    setChecking(client);
    const value = await run({ op: live ? 'test-connection' : 'discover', client }) as Discovery | undefined;
    if (value) setCatalogs(previous => ({ ...previous, [client]: value }));
    setChecking(null);
  }

  function clearProvider(provider: Provider) {
    setCatalogs(previous => {
      const copy = { ...previous };
      delete copy[provider];
      if (provider === 'deepseek' || provider === 'glm') delete copy[`claude-${provider}`];
      return copy;
    });
  }

  async function newConversation() {
    if (!project) { setSetup(true); return; }
    const value = await run({ op: 'conversation', project: project.id, name: 'New conversation' }) as Conversation | undefined;
    if (value) {
      setData(previous => previous.conversations.some(item => item.id === value.id) ? previous :
        { ...previous, conversations: [...previous.conversations, value] });
      setConversationId(value.id);
      setPage('chat');
    }
  }

  function selectProject(id: string) {
    setProjectId(id);
    setConversationId(data.conversations.filter(item => item.project === id).at(-1)?.id ?? '');
    setPage('chat');
    if (innerWidth < 740) setLeft(false);
  }

  const visible = (id: string) => id === conversation?.id;
  return <div className={`app-shell ${left ? 'left-open' : ''} ${right ? 'right-open' : ''}`}>
    {left && <aside className="navigation" aria-label="Projects and conversations">
      <div className="brand"><span className="brand-mark"><Mark/></span><span>AOM Studio</span><IconButton name="sidebar" label="Hide sidebar" onClick={() => setLeft(false)}/></div>
      <div className="navigation-actions">
        <button className={page === 'chat' ? 'selected' : ''} onClick={() => void newConversation()}><Icon name="edit"/>New conversation</button>
        <button className={page === 'organization' ? 'selected' : ''} onClick={() => setPage('organization')}><Icon name="team"/>Organization</button>
      </div>
      <div className="navigation-list">
        <div className="section-label">Projects<IconButton name="plus" label="Create project" onClick={() => setSetup(true)}/></div>
        {data.organizations.map(org => <div className="org-group" key={org.id}>
          <div className="org-name">{org.name}</div>
          {data.projects.filter(item => item.organization === org.id).map(item => <button key={item.id}
            className={item.id === projectId ? 'selected' : ''} onClick={() => selectProject(item.id)}><Icon name="folder"/><span>{item.name}</span></button>)}
        </div>)}
        <div className="section-label history-label">Conversations</div>
        {data.conversations.filter(item => item.project === projectId).map(item => <button key={item.id}
          className={item.id === conversationId && page === 'chat' ? 'selected' : ''} onClick={() => {
            setConversationId(item.id); setPage('chat'); if (innerWidth < 740) setLeft(false);
          }}><Icon name="chat" size={16}/><span>{item.name}</span></button>)}
      </div>
      <footer className="navigation-footer">
        <button className={page === 'settings' ? 'selected' : ''} onClick={() => setPage('settings')}><Icon name="settings"/>Settings</button>
        <IconButton name={theme === 'dark' ? 'sun' : 'moon'} label="Toggle appearance" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}/>
      </footer>
    </aside>}
    <main className="workspace">
      <header className="topbar">
        {!left && <IconButton name="sidebar" label="Show sidebar" onClick={() => setLeft(true)}/>}
        <div className="breadcrumb"><span>{project?.name ?? 'Workspace'}</span><span className="slash">/</span>
          <strong>{page === 'chat' ? 'Conversation' : page === 'organization' ? 'Organization' : 'Settings'}</strong></div>
        {project?.demo && <span className="mode">Simulation</span>}
        <div className="top-actions">
          {data.stopped ? <button className="button compact" onClick={() => void run({ op: 'resume' })}>Resume team</button> :
            <IconButton name="stop" label="Stop all team execution" onClick={() => void run({ op: 'stop' })}/>}
          <IconButton name="team" label={right ? 'Hide team panel' : 'Show team panel'} className={right ? 'selected' : ''} onClick={() => setRight(!right)}/>
        </div>
      </header>
      {error && <div className="error-banner" role="alert"><span>{error}</span><IconButton name="close" label="Dismiss error" onClick={() => setError('')}/></div>}
      {page === 'chat' && <>
        <div className="transcript" ref={scroll} onScroll={event => {
          const element = event.currentTarget;
          follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 100;
        }}>
          {!ready ? <div className="chat-empty">Opening your workspace…</div> : <>
            <div className="reading-column">
              {!data.messages.some(message => visible(message.conversation)) && <div className="chat-empty">
                <span className="empty-mark"><Mark/></span>
                <h1>{project ? 'What should the team work on?' : 'Build your AI team'}</h1>
                <p>{project ? (roster.length ? 'Send a request to the team lead or plan a project.' : 'Describe the outcome you want. Studio can propose a team and a delivery plan.') : 'Create a project, connect a native client and choose your team.'}</p>
                {!project ? <button className="button primary" onClick={() => setSetup(true)}>Create a project</button> :
                  !roster.length && <button className="button" onClick={() => setPage('organization')}>Configure the team</button>}
              </div>}
              {data.messages.filter(message => visible(message.conversation)).map(message => <TranscriptMessage key={message.id} message={message} artifacts={data.artifacts} run={run}/>)}
              {projectRuns.filter(item => visible(item.conversation)).map(item => <ProjectRunCard key={item.id} item={item}
                tasks={data.tasks} stopped={data.stopped} run={run}/>)}
              {data.tasks.filter(task => visible(task.conversation) && task.briefs && !task.dispatched && task.status === 'done')
                .map(task => <BriefReview key={task.id} task={task} members={roster} paused={data.stopped} run={run}/>)}
              {data.streams.filter(stream => visible(stream.conversation) && !data.tasks.some(task => task.id === stream.task && task.flow)).map(stream => {
                const name = roster.find(member => member.id === stream.member)?.name ?? 'Agent';
                return <article key={stream.task} className="message agent-message streaming"><Avatar name={name}/>
                  <div className="message-content"><header><strong>{name}</strong><span>Streaming</span></header>
                    <div className="rich"><RichText text={stream.text}/></div></div></article>;
              })}
              {data.approvals.filter(item => visible(item.conversation) && item.status === 'pending').map(item => <div key={item.id} className="approval">
                <strong>{clients[item.client]} approval requested</strong><p>{item.description}</p>
                <div className="row"><button className="button" onClick={() => void run({ op: 'approve', id: item.id, allow: false })}>Deny</button>
                  {item.approvable && <button className="button primary" onClick={() => void run({ op: 'approve', id: item.id, allow: true })}>Allow once</button>}
                  {!item.approvable && <span className="muted">Outside project permissions</span>}</div>
              </div>)}
            </div>
          </>}
        </div>
        {conversation && <Composer key={conversation.id} conversation={conversation.id} roster={roster}
          stopped={data.stopped} busy={busy} demo={project?.demo ?? false} chief={project?.chief} projectActive={projectActive} run={run}/>}
      </>}
      {page === 'organization' && <Organization project={project} roster={roster} catalogs={catalogs} checking={checking}
        discover={discover} run={run} setup={() => setSetup(true)} chart={latestTeam?.plan && <OrganizationChart
          plan={latestTeam.plan} candidates={latestTeam.candidates} members={latestTeam.members}
          present={roster.map(member => member.id)} activity={data.activity}/>}/>}
      {page === 'settings' && <div className="page-content">
        <h1>Settings</h1><h2>Appearance</h2>
        <div className="row"><button className={`button ${theme === 'light' ? 'primary' : ''}`} onClick={() => setTheme('light')}>Light</button>
          <button className={`button ${theme === 'dark' ? 'primary' : ''}`} onClick={() => setTheme('dark')}>Dark</button></div>
        <Connections run={run} check={discover} checking={checking} catalogs={catalogs} clear={clearProvider}/>
      </div>}
    </main>
    {right && <aside className="team-panel" aria-label="Team and tasks">
      <header><h2>Team</h2><IconButton name="close" label="Close team panel" onClick={() => setRight(false)}/></header>
      <div className="team-content"><div className="section-label">Members <span>{roster.length}</span></div>
        {roster.map(member => <div className="member-row" key={member.id}>
          <Avatar name={member.name}/><div><strong>{member.name}{member.lead && <span className="lead-label">Lead</span>}</strong>
            <span className="member-role">{member.role}</span>
            <small>{clients[member.client]}{member.model && ` · ${member.model}`}</small></div>
          <span className={`status-dot ${data.activity.includes(member.id) ? 'working' : ''}`}
            title={data.activity.includes(member.id) ? 'Running' : 'Idle'}/>
        </div>)}
        {!roster.length && <p className="muted panel-empty">No members in this project.</p>}
        {project && <button className="team-edit" onClick={() => setPage('organization')}><Icon name="edit" size={15}/>Edit team</button>}
        <div className="section-label task-heading">Tasks <span>{data.tasks.filter(task => visible(task.conversation)).length}</span></div>
        {!data.tasks.some(task => visible(task.conversation)) && <p className="muted panel-empty">Tasks appear here as work begins.</p>}
        {data.tasks.filter(task => visible(task.conversation)).slice().reverse().map(task => <TaskRow key={task.id}
          task={task} name={roster.find(member => member.id === task.member)?.name} paused={data.stopped} run={run}/>)}
      </div>
      {data.stopped && <footer className="paused-note">Team execution stopped</footer>}
    </aside>}
    {setup && <Setup organizations={data.organizations} run={run} close={() => setSetup(false)} created={async item => {
      const snapshot = await run({ op: 'snapshot' }) as Snapshot | undefined;
      if (snapshot) {
        setData(snapshot);
        setConversationId(snapshot.conversations.find(thread => thread.project === item.id)?.id ?? '');
      }
      setProjectId(item.id); setPage('chat'); setSetup(false);
      if (innerWidth >= 1050) setRight(true);
    }}/>}
  </div>;
}

function TaskRow({ task, name, paused, run }: { task: Task; name?: string; paused: boolean; run: Run }) {
  const retry = !task.flow && ['failed', 'interrupted', 'cancelled'].includes(task.status) && task.attempt < 3;
  return <div className="task-row"><div><strong>{name ?? (task.flow?.stage === 'plan' ? 'Project planner' : 'Former member')}</strong><span className={`task-status ${task.status}`}>{task.status}</span></div>
    <p title={task.reason === 'result' ? 'Summarize the delivered result' : task.text}>{task.reason === 'result' ? 'Summarize delivered result' : task.text}</p>
    {task.error && <small>{task.error}</small>}
    {(task.status === 'queued' || task.status === 'running') && <button className="text-button" onClick={() => void run({ op: 'cancel', id: task.id })}>Cancel</button>}
    {retry && <button className="text-button" disabled={paused} onClick={() => void run({ op: 'retry', id: task.id })}>Retry after review</button>}
  </div>;
}

function Composer({ conversation, roster, stopped, busy, demo, chief, projectActive, run }: {
  conversation: string; roster: Member[]; stopped: boolean; busy: boolean; demo: boolean; chief?: string; projectActive: boolean; run: Run;
}) {
  const [text, setText] = useState('');
  const [member, setMember] = useState('');
  const [privateTurn, setPrivate] = useState(false);
  const [mention, setMention] = useState(false);
  const [files, setFiles] = useState<Artifact[]>([]);
  const [sending, setSending] = useState(false);
  const [planning, setPlanning] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const lead = roster.find(item => item.lead);
  const selected = roster.find(item => item.id === member);
  const canPlan = Boolean(text.trim()) && !stopped && !sending && !privateTurn && !files.length && !projectActive;
  const canSend = text.trim() && !stopped && (selected || lead) && !sending;

  function choose(item: Member) {
    setMember(item.id); setMention(false);
    setText(value => value.endsWith('@') ? value.slice(0, -1) : value);
    input.current?.focus();
  }

  async function send() {
    if (!canSend) return;
    setSending(true);
    const result = await run({ op: 'send', conversation, member: selected?.id, private: privateTurn && Boolean(selected),
      text, attachments: files.map(item => item.id) });
    if (result === null) { setText(''); setFiles([]); setMention(false); }
    setSending(false);
  }

  async function draft() {
    if (!text.trim() || stopped || sending || files.length || privateTurn) return;
    setSending(true);
    const result = await run({ op: 'draft-briefs', conversation, goal: text });
    if (result === null) { setText(''); setMention(false); }
    setSending(false);
  }

  return <footer className="composer-area"><div className="composer-wrap">
    {planning && <ChoosePlanner conversation={conversation} goal={text} run={run}
      close={() => setPlanning(false)} started={() => { setText(''); setPlanning(false); setMention(false); }}/>}
    {mention && <div className="mention-menu" role="group" aria-label="Choose recipient">
      <button onClick={() => { setMember(''); setPrivate(false); setMention(false); input.current?.focus(); }}>Team lead · {lead?.name ?? 'Unassigned'}</button>
      {roster.map(item => <button key={item.id} onClick={() => choose(item)}><Avatar name={item.name}/>{item.name}<small>{item.role}</small></button>)}
    </div>}
    <div className="composer">
      <div className="composer-context">
        <button className="recipient" type="button" aria-expanded={mention} onClick={() => setMention(!mention)}>@ {selected?.name ?? 'Team lead'}</button>
        {selected && <label className="check"><input type="checkbox" checked={privateTurn} onChange={event => setPrivate(event.target.checked)}/>Private turn</label>}
      </div>
      <textarea ref={input} rows={2} aria-label="Message to the team" placeholder={stopped ? 'Resume the team to send a message' : 'Message the team…'}
        value={text} maxLength={16000} onChange={event => { setText(event.target.value); if (event.target.value.endsWith('@')) setMention(true); }}
        onKeyDown={event => {
          if (event.key === 'Escape') setMention(false);
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (mention) setMention(false); else if (!roster.length && canPlan) setPlanning(true); else void send();
          }
        }}/>
      {files.length > 0 && <div className="attached">{files.map(file => <span className="file-chip" key={file.id}>{file.name}
        <IconButton name="close" label={`Remove ${file.name}`} onClick={() => setFiles(previous => previous.filter(item => item.id !== file.id))}/></span>)}</div>}
      <div className="composer-toolbar">
        <IconButton name="attach" label="Attach a text file" disabled={files.length >= 4} onClick={() => {
          void run({ op: 'attachment', conversation }).then(value => { if (value) setFiles(previous => [...previous, value as Artifact].slice(0, 4)); });
        }}/>
        <button className="button compact" type="button" disabled={!canPlan}
          onClick={() => setPlanning(true)}>Plan project</button>
        {chief && <button className="button compact" type="button" title="Draft briefs from the text in the composer"
          disabled={!text.trim() || stopped || sending || files.length > 0 || privateTurn}
          onClick={() => void draft()}>Draft team briefs</button>}
        {busy && <IconButton name="stop" label="Stop team" onClick={() => void run({ op: 'stop' })}/>}
        <IconButton name="send" label="Send message" className="send-button" disabled={!canSend} onClick={() => void send()}/>
      </div>
    </div>
    <div className="composer-hint">{demo ? 'Simulation · No live agent calls' : 'Enter to send · Shift+Enter for a new line'}</div>
  </div></footer>;
}

function Organization({ project, roster, catalogs, checking, discover, run, setup, chart }: {
  project?: Project; roster: Member[]; catalogs: Partial<Record<Client, Discovery>>; checking: Client | null;
  discover: (client: Client) => Promise<void>; run: Run; setup: () => void; chart?: React.ReactNode;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const selected = roster.find(member => member.id === editing);
  useEffect(() => setEditing(null), [project?.id]);
  return <div className="page-content"><div className="page-title"><h1>Organization</h1>
    {project && <button className="button primary" onClick={() => setEditing('new')}><Icon name="plus" size={16}/>Add member</button>}</div>
    {!project ? <div className="inline-empty"><p>Create a project to configure a team.</p><button className="button" onClick={setup}>Create a project</button></div> : <>
      <p className="muted">{project.name} · {project.demo ? 'Simulated team' : 'Connected clients'}</p>
      {chart && <section className="project-work"><h3>Reporting structure</h3>{chart}</section>}
      <section className="settings-item"><div><h3>Chief assistant</h3><p>Drafts role prompts and task briefs for your review.</p></div>
        <select className="field" aria-label="Chief assistant" value={project.chief ?? ''} onChange={event => {
          void run({ op: 'chief', project: project.id, member: event.target.value || null });
        }}>
          <option value="">Unassigned</option>
          {roster.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select>
      </section>
      {roster.map(member => <section key={member.id} className="settings-item">
        <div className="row"><Avatar name={member.name}/><div><h3>{member.name} {member.lead && <span className="lead-label">Lead</span>}</h3>
          <p>{member.role} · {clients[member.client]}{member.model && ` · ${member.model}`}</p></div></div>
        <button className="button" onClick={() => setEditing(member.id)}>Edit</button>
      </section>)}
      {!roster.length && <p className="muted">Add a member and designate a team lead.</p>}
      {editing && <MemberEditor key={editing} project={project} member={selected} first={roster.length === 0}
        catalogs={catalogs} checking={checking} discover={discover} run={run} close={() => setEditing(null)}/>}
    </>}
  </div>;
}

function MemberEditor({ project, member, first, catalogs, checking, discover, run, close }: {
  project: Project; member?: Member; first: boolean; catalogs: Partial<Record<Client, Discovery>>; checking: Client | null;
  discover: (client: Client) => Promise<void>; run: Run; close: () => void;
}) {
  const [value, setValue] = useState<MemberInput>(member ?? { project: project.id, name: '', role: '', instructions: '',
    client: project.demo ? 'mock' : 'codex', model: '', effort: '', lead: first, canDelegate: first });
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [saving, setSaving] = useState(false);
  const catalog = catalogs[value.client];
  const efforts = catalog?.models.find(model => model.id === value.model)?.efforts ?? [];
  const update = (fields: Partial<MemberInput>) => setValue(previous => ({ ...previous, ...fields }));
  return <dialog open className="editor" aria-label="Member configuration"><form onSubmit={event => {
    event.preventDefault(); setSaving(true);
    void run({ op: 'member', data: value }).then(result => { setSaving(false); if (result) close(); });
  }}>
    <div className="editor-title"><h2>{member ? 'Edit member' : 'Add member'}</h2><IconButton name="close" label="Close member editor" onClick={close}/></div>
    <div className="form-grid"><label>Name<input autoFocus required maxLength={100} value={value.name} onChange={event => update({ name: event.target.value })}/></label>
      <label>Role<input required maxLength={100} value={value.role} onChange={event => update({ role: event.target.value })}/></label></div>
    <label>Responsibilities<textarea rows={3} maxLength={4000} value={value.instructions} onChange={event => update({ instructions: event.target.value })}/></label>
    <label>Client<select value={value.client} onChange={event => update({ client: event.target.value as Client, model: '', effort: '' })}>
      {(project.demo ? ['mock'] as const : realClients).map(client => <option key={client} value={client}>{clients[client]}</option>)}
    </select></label>
    {!project.demo && <div className="row connection-line">
      <button type="button" className="button compact" disabled={checking !== null} onClick={() => void discover(value.client)}>
        {checking === value.client ? 'Checking…' : 'Refresh model options'}</button>
      <span className="muted">{catalog?.ready ? `${catalog.models.length} options` : catalog?.detail}</span></div>}
    <div className="form-grid"><label>Model<select value={value.model} onChange={event => update({ model: event.target.value, effort: '' })}>
      <option value="">Client default</option>{value.model && !catalog?.models.some(model => model.id === value.model) && <option value={value.model}>{value.model}</option>}
      {catalog?.models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label>
      <label>Reasoning<select value={value.effort} onChange={event => update({ effort: event.target.value })}>
        <option value="">Client default</option>{value.effort && !efforts.includes(value.effort) && <option value={value.effort}>{value.effort}</option>}
        {efforts.map(effort => <option key={effort} value={effort}>{effort}</option>)}</select></label></div>
    <label className="check"><input type="checkbox" checked={value.lead} onChange={event => update({ lead: event.target.checked })}/>Team lead</label>
    <label className="check"><input type="checkbox" checked={value.canDelegate} onChange={event => update({ canDelegate: event.target.checked })}/>Can assign tasks</label>
    <div className="editor-footer">{member && <button type="button" className="text-button" onClick={() => {
      if (!confirmRemove) setConfirmRemove(true);
      else void run({ op: 'remove', id: member.id }).then(result => { if (result === null) close(); });
    }}>{confirmRemove ? 'Confirm removal' : 'Remove member'}</button>}
      <button className="button primary" disabled={saving} type="submit">Save member</button></div>
  </form></dialog>;
}

function Setup({ organizations, run, close, created }: {
  organizations: Snapshot['organizations']; run: Run; close: () => void; created: (project: Project) => Promise<void>;
}) {
  const [org, setOrg] = useState(organizations[0]?.id ?? '');
  const [name, setName] = useState('');
  const [orgName, setOrgName] = useState('');
  const [simulation, setSimulation] = useState(false);
  const [emptyRoster, setEmptyRoster] = useState(false);
  const [working, setWorking] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => { modal.current?.showModal(); }, []);
  return <dialog ref={modal} className="editor setup" onCancel={close} aria-label="Create project"><form onSubmit={event => {
    event.preventDefault();
    setWorking(true);
    void (async () => {
      try {
        const organization = org || (await run({ op: 'organization', name: orgName }) as { id: string } | undefined)?.id;
        if (!organization) return;
        setOrg(organization);
        const project = await run({ op: 'project', organization, name, demo: simulation, emptyRoster }) as Project | null | undefined;
        if (project) await created(project);
      } finally { setWorking(false); }
    })();
  }}>
    <div className="editor-title"><h2>Create a project</h2><IconButton name="close" label="Close setup" onClick={close}/></div>
    {organizations.length > 0 && <label>Organization<select value={org} onChange={event => setOrg(event.target.value)}>
      <option value="">New organization</option>{organizations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
    {!org && <label>Organization name<input autoFocus required maxLength={100} value={orgName} onChange={event => setOrgName(event.target.value)}/></label>}
    <label>Project name<input required maxLength={100} value={name} onChange={event => setName(event.target.value)}/></label>
    <label className="check"><input type="checkbox" checked={simulation} onChange={event => setSimulation(event.target.checked)}/>Use a simulated team</label>
    {simulation && <label className="check"><input type="checkbox" checked={emptyRoster} onChange={event =>
      setEmptyRoster(event.target.checked)}/>Start with an empty roster</label>}
    <p className="muted">{simulation ? 'Simulation makes no provider calls.' : 'Studio will ask you to choose the project folder.'}</p>
    <div className="editor-footer"><button className="button primary" disabled={working}>{working ? 'Creating…' : 'Create project'}</button></div>
  </form></dialog>;
}

createRoot(document.getElementById('root')!).render(<App/>);
