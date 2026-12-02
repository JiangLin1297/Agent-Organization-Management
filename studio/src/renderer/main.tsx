import { RolePromptLibrary } from './role-prompts.js';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {
  Approval, Artifact, Client, Command, Conversation, DesktopApi, Discovery, EvidenceTask, Member, MemberInput, Message, Project, ProjectFileEditOutcome, Result, Snapshot, Task,
} from '../shared/domain.js';
import { clientNames as clients, realClients, type Provider } from '../shared/connections.js';
import { defaultMemberName, isStudioLocale, memberNameLimit } from '../shared/language.js';
import { canReportTo } from '../shared/reporting.js';
import { currentLocale, setUiLocale, t } from './i18n.js';
import { SidebarArchive, SidebarItems, conversationTitle } from './sidebar-items.js';
import { ChatModelPicker } from './chat-model.js';
import { FirstChat } from './first-chat.js';
import { Dictation } from './dictation.js';
import { Connections } from './connections.js';
import { HrBenchmarkEntry } from './hr-benchmark.js';
import type { ProjectRun } from '../shared/project-run.js';
import { ChoosePlanner, ProjectRunCard } from './project-work.js';
import { ProjectEvidence } from './project-evidence.js';
import { MemberMenu, type MemberMenuAnchor } from './member-menu.js';
import { BriefReview } from './briefing.js';
import { TokenUsageBadge } from './token-usage.js';
import { Icon, Mark } from './icons.js';
import './style.css';
import { startWeb } from './web-bridge.js';

declare global { interface Window { aom: DesktopApi; aomDesktop?: boolean } }

const empty: Snapshot = { organizations: [], projects: [], conversations: [], members: [], tasks: [],
  messages: [], projectRuns: [], approvals: [], artifacts: [], stopped: false, activity: [], streams: [] };
type Page = 'chat' | 'organization' | 'settings';
type Run = (command: Command, reportError?: (message: string) => void) => Promise<Result | undefined>;

const editOutcomes: Record<ProjectFileEditOutcome | 'denied', string> = {
  applied: 'File edit applied.',
  denied: 'File edit denied.',
  stale: 'File edit skipped because the file changed or became inaccessible.',
  'no-match': 'File edit skipped because the original text must appear exactly once in a UTF-8 file.',
  'too-large': 'File edit skipped because the result exceeds 64 KiB.',
  'write-failed': 'The file write failed. The original contents were restored.',
  'verify-file': 'The file write failed. Check the file for partial changes.',
  expired: 'File edit approval expired.',
};

function reviewText(text: string) {
  return JSON.stringify(text).replace(/[\u00a0\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function ApprovalCard({ item, run }: { item: Approval; run: Run }) {
  const edit = item.fileEdit;
  const pending = item.status === 'pending';
  const outcome = edit?.outcome ?? (item.status === 'denied' || item.status === 'expired' ? item.status : undefined);
  const preview = edit && <div className="edit-preview">
    <div>{t('Current text')}</div><pre tabIndex={0}>{reviewText(edit.oldText)}</pre>
    <div>{t('Replacement text')}</div><pre tabIndex={0}>{reviewText(edit.newText)}</pre>
  </div>;
  return <div className="approval">
    <strong>{clients[item.client]} {t('approval requested')}</strong>
    <p>{t(item.description)}</p>
    {edit && <p><code>{edit.path}</code></p>}
    {pending ? <>
      {preview}
      <div className="row"><button className="button" onClick={() => void run({ op: 'approve', id: item.id, allow: false })}>{t('Deny')}</button>
        {item.approvable && <button className="button primary" onClick={() => void run({ op: 'approve', id: item.id, allow: true })}>{t('Allow once')}</button>}
        {!item.approvable && <span className="muted">{t('Outside project permissions')}</span>}</div>
    </> : <>
      <p role="status">{outcome ? t(editOutcomes[outcome]) : t('Applying approved file edit…')}</p>
      <details><summary>{t('Reviewed replacement')}</summary>{preview}</details>
    </>}
  </div>;
}

function IconButton({ name, label, onClick, className = '', disabled = false }: {
  name: string; label: string; onClick: () => void; className?: string; disabled?: boolean;
}) {
  return <button type="button" className={`icon-button ${className}`} title={label} aria-label={label} onClick={onClick} disabled={disabled}><Icon name={name}/></button>;
}

function Avatar({ name, user = false }: { name: string; user?: boolean }) {
  const title = name.split(' · ')[0];
  const words = title.split(/\s+/).filter(Boolean);
  const initials = (words.length > 1 ? words.slice(0, 2).map(word => Array.from(word)[0]) : Array.from(title).slice(0, 1))
    .join('').toUpperCase();
  return <span className={`avatar ${user ? 'user-avatar' : ''}`}>{initials}</span>;
}

function Copy({ text }: { text: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  return <IconButton name={status === 'copied' ? 'check' : 'copy'}
    label={status === 'copied' ? t("Copied") : status === 'failed' ? t("Copy failed, retry") : t("Copy text")} onClick={() => {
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

function AttachmentPreview({ artifact, run }: { artifact: Artifact; run: Run }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!artifact.image) return;
    let active = true;
    void run({ op: 'image-preview', conversation: artifact.conversation, id: artifact.id }, () => {}).then(result => {
      if (active && result && 'dataUrl' in result) setUrl(result.dataUrl);
    });
    return () => { active = false; };
  }, [artifact.image, artifact.conversation, artifact.id, run]);
  return url ? <img className="attachment-preview" src={url} alt="" loading="lazy"/> : null;
}

function TranscriptMessage({ message, artifacts, task, run }: { message: Message; artifacts: Artifact[]; task?: Task; run: Run }) {
  const agent = message.kind !== 'user';
  if (message.kind === 'dispatch' || message.kind === 'progress') {
    return <article className="event-row"><Icon name={message.kind === 'dispatch' ? 'arrow' : 'chat'} size={15}/>
      <div><strong>{!message.member && message.sender === 'You' ? t('You') : message.sender}</strong> {message.kind === 'dispatch' ? <>{t("assigned work to")} <strong>{message.recipient}</strong></> : t("reported progress")}
        <p>{t(message.text)}</p></div></article>;
  }
  return <article className={`message ${agent ? 'agent-message' : 'your-message'} ${message.kind === 'error' ? 'error-message' : ''}`}>
    <Avatar name={!message.member && message.sender === 'You' ? t('You') : message.sender} user={!agent}/>
    <div className="message-content">
      <header><strong>{!message.member && message.sender === 'You' ? t('You') : message.sender}</strong>
        {message.recipient && <span>{t('To')} {message.recipient}</span>}{message.private && <span>{t("Private turn")}</span>}
        {message.kind === 'result' && <span>{t("Task result")}</span>}
        {message.chatModel && <span>{t(clients[message.chatModel.client])} · {message.chatModel.model || t('Client default')}</span>}</header>
      <div className="rich"><RichText text={message.text}/></div>
      {message.attachments?.map(id => {
        const artifact = artifacts.find(item => item.id === id);
        return artifact && <button key={id} className="file-chip" onClick={() => void run({ op: 'artifact', conversation: message.conversation, id })}>
          <AttachmentPreview artifact={artifact} run={run}/>
          <Icon name="download" size={15}/>{artifact.name}</button>;
      })}
      {agent && message.kind !== 'error' && <footer className="message-actions">
        <Copy text={message.text}/>
        {(message.kind === 'agent' || message.kind === 'result') && <IconButton name="download"
          label={t('Save reply as Markdown')} onClick={() => {
            if (window.aomDesktop) {
              void run({op:'save-reply', conversation:message.conversation, message:message.id});
              return;
            }
            const url = URL.createObjectURL(new Blob([message.text], {type:'text/markdown;charset=utf-8'}));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'reply.md';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}/>}
        {task && (!task.flow || task.flow.stage === 'deliver') && <TokenUsageBadge tasks={[task]}/>}
        <time dateTime={new Date(message.time).toISOString()}>
          {new Intl.DateTimeFormat(currentLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(message.time)}
        </time></footer>}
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
  useEffect(() => {
    const compact = matchMedia('(max-width: 739px)');
    const overlayTeam = matchMedia('(max-width: 1049px)');
    const hideNavigation = (event: MediaQueryListEvent) => { if (event.matches) setLeft(false); };
    const hideTeam = (event: MediaQueryListEvent) => { if (event.matches) setRight(false); };
    compact.addEventListener('change', hideNavigation);
    overlayTeam.addEventListener('change', hideTeam);
    return () => {
      compact.removeEventListener('change', hideNavigation);
      overlayTeam.removeEventListener('change', hideTeam);
    };
  }, []);
  const [locale, setLocale] = useState(currentLocale);
  const [drafts, setDrafts] = useState<Record<string, ComposerDraft>>({});
  function updateDraft(id: string, update: (draft: ComposerDraft) => ComposerDraft) {
    setDrafts(previous => ({ ...previous, [id]: update(previous[id] ?? emptyComposerDraft) }));
  }
  const [theme, setTheme] = useState(localStorage.getItem('theme') ?? 'light');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [setup, setSetup] = useState(false);
  const [composerFocus, setComposerFocus] = useState(0);
  const [memberMenu, setMemberMenu] = useState<MemberMenuAnchor | null>(null);
  const [memberEditor, setMemberEditor] = useState<{ id: string; renameOnly: boolean } | null>(null);
  const dismissMemberMenu = useCallback(() => setMemberMenu(null), []);
  const [catalogs, setCatalogs] = useState<Partial<Record<Client, Discovery>>>({});
  const [checking, setChecking] = useState<Client | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const project = data.projects.find(item => item.id === projectId && !item.archived);
  const conversation = project && data.conversations.find(item => item.id === conversationId && item.project === projectId && !item.archived);
  const roster = data.members.filter(item => item.project === projectId);
  const menuMember = roster.find(item => item.id === memberMenu?.member);
  const editingMember = roster.find(item => item.id === memberEditor?.id);
  const directMember = roster.find(item => item.id === conversation?.directMember);
  const projectRuns = useMemo(() => data.projectRuns.filter(item => item.project === projectId), [data.projectRuns, projectId]);
  const projectActive = projectRuns.some(item => ['planning', 'approval', 'running'].includes(item.status));
  const busy = Boolean(conversation && (
    data.tasks.some(task => task.conversation === conversation.id && ['queued', 'running'].includes(task.status)) ||
    projectRuns.some(item => item.conversation === conversation.id && ['planning', 'approval', 'running'].includes(item.status))
  ));

  const run: Run = useCallback(async (command, reportError = setError) => {
    try {
      const result = await window.aom.run(command);
      if (!result.ok) throw new Error(result.error);
      return result.value;
    } catch (err) {
      reportError(err instanceof Error ? err.message : 'Studio could not complete the operation.');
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
    const selected = data.projects.find(item => item.id === projectId && !item.archived) ?? data.projects.find(item => !item.archived);
    if (!selected) { setProjectId(''); setConversationId(''); return; }
    if (selected.id !== projectId) setProjectId(selected.id);
    const threads = data.conversations.filter(item => item.project === selected.id && !item.archived);
    if (!threads.some(item => item.id === conversationId)) setConversationId(threads.at(-1)?.id ?? '');
  }, [data.projects, data.conversations, ready, projectId, conversationId]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  useEffect(() => { localStorage.setItem('project', projectId); }, [projectId]);
  useEffect(() => { localStorage.setItem('conversation', conversationId); follow.current = true; }, [conversationId]);
  useEffect(() => {
    if (scroll.current && follow.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [data.messages, data.streams, page]);

  const discover = useCallback(async (client: Client, live = false) => {
    setChecking(client);
    const value = await run({ op: live ? 'test-connection' : 'discover', client }) as Discovery | undefined;
    if (value) setCatalogs(previous => ({ ...previous, [client]: value }));
    setChecking(current => current === client ? null : current);
  }, [run]);

  function clearProvider(provider: Provider) {
    setCatalogs(previous => {
      const copy = { ...previous };
      delete copy[provider];
      if (provider === 'deepseek' || provider === 'glm') delete copy[`claude-${provider}`];
      return copy;
    });
  }

  function activateConversation(thread: Conversation) {
    setData(previous => ({ ...previous, conversations: previous.conversations.some(item => item.id === thread.id)
      ? previous.conversations.map(item => item.id === thread.id ? thread : item) : [...previous.conversations, thread] }));
    setConversationId(thread.id);
    setPage('chat');
  }

  async function openMemberConversation(member: Member) {
    dismissMemberMenu();
    const thread = await run({ op: 'member-conversation', project: member.project, member: member.id }) as Conversation | undefined;
    if (thread) {
      setProjectId(thread.project);
      activateConversation(thread);
      setComposerFocus(previous => previous + 1);
      if (innerWidth < 1050) setRight(false);
    }
  }

  async function newConversation() {
    if (!project) { setSetup(true); return; }
    const value = await run({ op: 'conversation', project: project.id, name: 'New conversation' }) as Conversation | undefined;
    if (value) activateConversation(value);
  }

  function selectProject(id: string) {
    setProjectId(id);
    setConversationId(data.conversations.filter(item => item.project === id && !item.archived).at(-1)?.id ?? '');
    setPage('chat');
    if (innerWidth < 740) setLeft(false);
  }

  const visible = (id: string) => id === conversation?.id;
  const conversationTasks = data.tasks.filter(task => visible(task.conversation));
  const tasksById = new Map(conversationTasks.map(task => [task.id, task]));
  const visibleRuns = projectRuns.filter(item => visible(item.conversation));
  const visibleMessages = data.messages.filter(message => visible(message.conversation));
  const runIds = new Set(visibleRuns.map(item => item.id));
  const projectTasks = new Map(data.tasks.flatMap(task =>
    visible(task.conversation) && task.flow && runIds.has(task.flow.run) ? [[task.id, task.flow.run] as const] : []));
  const deliveries = new Map<string, Message[]>();
  const transcript = visibleMessages.filter(message => {
    const runId = message.kind === 'result' && message.task ? projectTasks.get(message.task) : undefined;
    if (!runId) return true;
    const results = deliveries.get(runId);
    if (results) results.push(message);
    else deliveries.set(runId, [message]);
    return false;
  });
  return <div className={`app-shell ${left ? 'left-open' : ''} ${right ? 'right-open' : ''}`}>
    {left && <aside className="navigation" aria-label={t("Projects and conversations")}>
      <div className="brand"><span className="brand-mark"><Mark/></span><span>AOM Studio</span><IconButton name="sidebar" label={t("Hide sidebar")} onClick={() => setLeft(false)}/></div>
      <div className="navigation-actions">
        <button className={page === 'chat' ? 'selected' : ''} onClick={() => void newConversation()}><Icon name="edit"/>{t("New conversation")}</button>
        <button className={page === 'organization' ? 'selected' : ''} onClick={() => setPage('organization')}><Icon name="team"/>{t("Organization")}</button>
      </div>
      <SidebarItems data={data} projectId={projectId} conversationId={conversationId} chatting={page === 'chat'} roster={roster}
        create={<IconButton name="plus" label={t('Create project')} onClick={() => setSetup(true)}/>}
        selectProject={selectProject} selectConversation={id => {
          setConversationId(id); setPage('chat'); if (innerWidth < 740) setLeft(false);
        }} run={run}/>
      <footer className="navigation-footer">
        <button className={page === 'settings' ? 'selected' : ''} onClick={() => setPage('settings')}><Icon name="settings"/>{t("Settings")}</button>
        <IconButton name={theme === 'dark' ? 'sun' : 'moon'} label={t("Toggle appearance")} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}/>
      </footer>
    </aside>}
    <main className="workspace">
      <header className="topbar">
        {!left && <IconButton name="sidebar" label={t("Show sidebar")} onClick={() => setLeft(true)}/>}
        <div className="breadcrumb"><span>{project?.name ?? t("Workspace")}</span><span className="slash">/</span>
          <strong>{page === 'chat' ? (conversation?.directMember ? conversationTitle(conversation, roster) : t('Conversation'))
            : page === 'organization' ? t('Organization') : t('Settings')}</strong></div>
        {project?.demo && <span className="mode">{t("Simulation")}</span>}
        <div className="top-actions">
          {page === 'chat' && conversation && <TokenUsageBadge key={conversation.id} total
            tasks={conversationTasks}/>}
          {data.stopped ? <button className="button compact" onClick={() => void run({ op: 'resume' })}>{t("Resume team")}</button> :
            <IconButton name="stop" label={t("Stop all team execution")} onClick={() => void run({ op: 'stop' })}/>}
          <IconButton name="team" label={right ? t("Hide team panel") : t("Show team panel")} className={right ? 'selected' : ''} onClick={() => setRight(!right)}/>
        </div>
      </header>
      {error && <div className="error-banner" role="alert"><span>{t(error)}</span><IconButton name="close" label={t("Dismiss error")} onClick={() => setError('')}/></div>}
      {page === 'chat' && <>
        <div className="transcript" ref={scroll} onScroll={event => {
          const element = event.currentTarget;
          follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 100;
        }}>
          {!ready ? <div className="chat-empty">{t("Opening your workspace…")}</div> : <>
            <div className="reading-column">
              {!visibleMessages.length && !visibleRuns.length && <div className="chat-empty">
                <span className="empty-mark"><Mark/></span>
                <h1>{conversation?.directMember ? t('Direct conversation')
                  : project ? t('What should the team work on?') : t('Build your AI team')}</h1>
                <p>{conversation?.directMember ? (directMember ? t('Only this member can receive messages in this conversation.')
                  : t('This member has left the team. You can still read the conversation.'))
                  : project ? (roster.length ? t('Send a request to the team lead or plan a project.')
                    : t('Describe the outcome you want. Studio can propose a team and a delivery plan.'))
                    : t('Create a project, connect a native client and choose your team.')}</p>
                {!project ? <button className="button primary" onClick={() => setSetup(true)}>{t("Create a project")}</button> :
                  !roster.length && <button className="button" onClick={() => setPage('organization')}>{t("Configure the team")}</button>}
              </div>}
              {transcript.map(message => <TranscriptMessage key={message.id} message={message} artifacts={data.artifacts} task={message.task ? tasksById.get(message.task) : undefined} run={run}/>)}
              {visibleRuns.map(item => <ProjectRunCard key={item.id} item={item}
                roster={roster} tasks={data.tasks} stopped={data.stopped} projectActive={projectActive} run={run}
                delivery={deliveries.get(item.id)?.map(message =>
                  <TranscriptMessage key={message.id} message={message} artifacts={data.artifacts} task={message.task ? tasksById.get(message.task) : undefined} run={run}/>)}
                hire={{ project, check: discover, checking, catalogs, clear: clearProvider }}/>)}
              {data.tasks.filter(task => visible(task.conversation) && task.briefs && !task.dispatched && task.status === 'done')
                .map(task => <BriefReview key={task.id} task={task} members={roster} paused={data.stopped} run={run}/>)}
              {data.streams.filter(stream => visible(stream.conversation) && !data.tasks.some(task => task.id === stream.task && task.flow)).map(stream => {
                const name = roster.find(member => member.id === stream.member)?.name ?? t("Agent");
                return <article key={stream.task} className="message agent-message streaming"><Avatar name={name}/>
                  <div className="message-content"><header><strong>{name}</strong><span>{t("Streaming")}</span></header>
                    <div className="rich"><RichText text={stream.text}/></div></div></article>;
              })}
              {data.approvals.filter(item => visible(item.conversation) && (item.status === 'pending' || item.fileEdit))
                .map(item => <ApprovalCard key={item.id} item={item} run={run}/>)}
            </div>
          </>}
        </div>
        {conversation && (!conversation.directMember || directMember) && <Composer key={conversation.id}
          projectId={conversation.project} conversation={conversation.id} thread={conversation}
          composerDraft={drafts[conversation.id] ?? emptyComposerDraft} updateDraft={updateDraft} openSettings={() => setPage('settings')} roster={roster} directMember={directMember} focusRequest={composerFocus}
          stopped={data.stopped} busy={busy} demo={project?.demo ?? false} chief={project?.chief} projectActive={projectActive} run={run}/>}
      </>}
      {page === 'organization' && <Organization project={project} roster={roster} catalogs={catalogs} checking={checking}
        discover={discover} run={run} setup={() => setSetup(true)} activity={data.activity}>
        {project && <OrganizationEvidence key={project.id} project={project.id} runs={projectRuns} run={run}/>}
      </Organization>}
      {page === 'settings' && <div className="page-content">
        <h1>{t("Settings")}</h1>
        <label className="settings-item"><strong>{t("Interface language")}</strong>
          <select className="field" value={locale} onChange={event => {
            const choice = event.target.value;
            if (isStudioLocale(choice)) {
              setUiLocale(choice);
              setLocale(choice);
            }
          }}>
            <option value="en" lang="en">English</option>
            <option value="zh-CN" lang="zh-CN">简体中文</option>
          </select>
        </label>
        <h2>{t("Appearance")}</h2>
        <div className="row"><button className={`button ${theme === 'light' ? 'primary' : ''}`} onClick={() => setTheme('light')}>{t("Light")}</button>
          <button className={`button ${theme === 'dark' ? 'primary' : ''}`} onClick={() => setTheme('dark')}>{t("Dark")}</button></div>
        {window.aomDesktop && <StorageSettings run={run}/>}
        <SidebarArchive data={data} run={run}/>
        <HrBenchmarkEntry run={run} project={project} check={discover} checking={checking} catalogs={catalogs} clear={clearProvider}/>
        {window.aomDesktop && <Connections run={run} check={discover} checking={checking} catalogs={catalogs} clear={clearProvider}/>}
      </div>}
    </main>
    {right && <aside className="team-panel" aria-label={t("Team and tasks")}>
      <header><h2>{t("Team")}</h2><IconButton name="close" label={t("Close team panel")} onClick={() => setRight(false)}/></header>
      <div className="team-content"><div className="section-label">{t("Members")} <span>{roster.length}</span></div>
        {roster.map(member => <button type="button" className="member-row" key={member.id} aria-haspopup="menu"
          aria-label={`${t('Member actions')}: ${member.name}`}
          aria-expanded={memberMenu?.member === member.id} onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMemberMenu({ member: member.id, trigger: event.currentTarget, x: rect.left, y: rect.bottom });
          }} onKeyDown={event => {
            if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            setMemberMenu({ member: member.id, trigger: event.currentTarget, x: rect.left, y: rect.bottom });
          }} onContextMenu={event => {
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            setMemberMenu({ member: member.id, trigger: event.currentTarget,
              x: event.clientX || rect.left, y: event.clientY || rect.bottom });
          }}>
          <Avatar name={member.name}/><span className="member-details"><strong>{member.name}{member.lead && <span className="lead-label">{t("Lead")}</span>}</strong>
            {!member.autoNameLocale && <>
              <span className="member-role">{member.role}</span>
              <small>{t(clients[member.client])}{member.model && ` · ${member.model}`}</small>
            </>}</span>
          <span className={`status-dot ${data.activity.includes(member.id) ? 'working' : ''}`}
            title={data.activity.includes(member.id) ? t('Running') : t('Idle')}/>
        </button>)}
        {!roster.length && <p className="muted panel-empty">{t("No members in this project.")}</p>}
        {project && <button className="team-edit" onClick={() => setPage('organization')}><Icon name="edit" size={15}/>{t("Edit team")}</button>}
        <div className="section-label task-heading">{t("Tasks")} <span>{data.tasks.filter(task => visible(task.conversation)).length}</span></div>
        {!data.tasks.some(task => visible(task.conversation)) && <p className="muted panel-empty">{t("Tasks appear here as work begins.")}</p>}
        {data.tasks.filter(task => visible(task.conversation)).slice().reverse().map(task => {
          const member = roster.find(item => item.id === task.member);
          const work = projectRuns.find(item => item.id === task.flow?.run);
          const name = work && task.flow?.stage === 'plan'
            ? defaultMemberName(work.locale === 'zh-CN' ? '项目规划员' : 'Project planner',
              work.planner.client, work.planner.model, work.locale)
            : member?.name;
          return <TaskRow key={task.id} task={task} name={name} paused={data.stopped} run={run}
            openChat={member ? () => void openMemberConversation(member) : undefined}/>;
        })}
      </div>
      {data.stopped && <footer className="paused-note">{t("Team execution stopped")}</footer>}
    </aside>}
    {right && memberMenu && menuMember && <MemberMenu anchor={memberMenu} dismiss={dismissMemberMenu}
      chat={() => void openMemberConversation(menuMember)}
      rename={() => { dismissMemberMenu(); memberMenu.trigger.focus(); setMemberEditor({ id: menuMember.id, renameOnly: true }); }}
      edit={() => { dismissMemberMenu(); memberMenu.trigger.focus(); setMemberEditor({ id: menuMember.id, renameOnly: false }); }}/>}
    {project && memberEditor && editingMember && <MemberEditor key={editingMember.id} project={project} member={editingMember}
      roster={roster} renameOnly={memberEditor.renameOnly} catalogs={catalogs} checking={checking}
      discover={discover} run={run} close={() => setMemberEditor(null)}/>}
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

function StorageSettings({ run }: { run: Run }) {
  const [path, setPath] = useState('');
  useEffect(() => {
    let active = true;
    void run({ op: 'storage-info' }).then(result => {
      if (active && result && 'storagePath' in result) setPath(result.storagePath);
    });
    return () => { active = false; };
  }, [run]);

  return <section className="settings-item connection-card" aria-label={t('Local storage')}>
    <h3>{t('Local storage')}</h3>
    {path && <p className="storage-path">{path}</p>}
    <div className="row">
      <button className="button" disabled={!path} onClick={() => void run({ op: 'open-storage' })}>
        {t('Open data folder')}
      </button>
    </div>
  </section>;
}

function TaskRow({ task, name, paused, run, openChat }: {
  task: Task; name?: string; paused: boolean; run: Run; openChat?: () => void;
}) {
  const retry = !task.flow && ['failed', 'interrupted', 'cancelled'].includes(task.status) && task.attempt < 3;
  const summary = task.reason === 'result' ? t('Summarize delivered result') : task.flow ? t(task.text) : task.text;
  const assignee = name ?? t(task.flow?.stage === 'plan' ? 'Project planner' : 'Former member');
  const Summary = openChat ? 'button' : 'div';
  return <div className="task-row">
    <Summary className="task-summary" type={openChat ? 'button' : undefined} onClick={openChat}
      aria-label={openChat ? `${t('Chat with member')}: ${assignee} · ${summary}` : undefined}>
      <span className="task-summary-heading">
        <strong>{assignee}</strong>
        <span className="task-summary-status">
          <span className={`task-status ${task.status}`}>{t(task.status)}</span>
          {openChat && <Icon name="chat" size={14}/>}
        </span>
      </span>
      <span className="task-summary-text" title={summary}>{summary}</span>
      {task.error && <small>{t(task.error)}</small>}
    </Summary>
    {(task.status === 'queued' || task.status === 'running') && <button className="text-button" onClick={() => void run({ op: 'cancel', id: task.id })}>{t('Cancel')}</button>}
    {retry && <button className="text-button" disabled={paused} onClick={() => void run({ op: 'retry', id: task.id })}>{t('Retry after review')}</button>}
  </div>;
}

interface ComposerDraft {
  text: string;
  member: string;
  privateTurn: boolean;
  files: Artifact[];
  sending: boolean;
}

const emptyComposerDraft: ComposerDraft = { text: '', member: '', privateTurn: false, files: [], sending: false };

function Composer({ composerDraft, updateDraft, openSettings, projectId, conversation, thread, roster, directMember, focusRequest, stopped, busy, demo, chief, projectActive, run }: {
  composerDraft: ComposerDraft; openSettings(): void; updateDraft(id: string, update: (draft: ComposerDraft) => ComposerDraft): void;
  projectId: string; conversation: string; thread: Conversation; roster: Member[]; directMember?: Member; focusRequest: number; stopped: boolean; busy: boolean; demo: boolean; chief?: string; projectActive: boolean; run: Run;
}) {
  const { text, member, privateTurn, files, sending } = composerDraft;
  const patchDraft = (patch: Partial<ComposerDraft>) => updateDraft(conversation, draft => ({ ...draft, ...patch }));
  const setText = (value: string | ((text: string) => string)) => updateDraft(conversation, draft => ({
    ...draft, text: typeof value === 'string' ? value : value(draft.text),
  }));
  const setFiles = (update: (files: Artifact[]) => Artifact[]) => updateDraft(conversation, draft => ({
    ...draft, files: update(draft.files),
  }));
  const [mention, setMention] = useState(false);
  const [firstChat, setFirstChat] = useState(false);
  const [planning, setPlanning] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (directMember?.id) input.current?.focus(); }, [directMember?.id, focusRequest]);
  const lead = roster.find(item => item.lead);
  const selected = directMember ?? roster.find(item => item.id === member);
  const recipientMissing = !directMember && Boolean(member) && !selected;
  const canPlan = !recipientMissing && !directMember && !busy && Boolean(text.trim()) && !stopped && !sending && !privateTurn && !files.length && !projectActive;
  const canSend = !recipientMissing && (text.trim() || files.length > 0) && !busy && !stopped && (selected || lead || !roster.length) && !sending;

  function choose(item: Member) {
    patchDraft({ member: item.id }); setMention(false);
    setText(value => value.endsWith('@') ? value.slice(0, -1) : value);
    input.current?.focus();
  }

  async function send(first?: Member) {
    if (!canSend && !first) return;
    if (!roster.length && !first) { setFirstChat(true); return; }
    patchDraft({ sending: true });
    const result = await run({ op: 'send', conversation, member: first?.id ?? selected?.id, private: Boolean(directMember) || (privateTurn && Boolean(selected)),
      text, attachments: files.map(item => item.id) });
    if (result === null) {
      updateDraft(conversation, draft => ({ ...draft, text: draft.text === text ? '' : draft.text,
        files: draft.files.filter(file => !files.some(sent => sent.id === file.id)) }));
      setMention(false);
    }
    patchDraft({ sending: false });
  }

  async function draft() {
    if (recipientMissing || !text.trim() || stopped || sending || files.length || privateTurn) return;
    patchDraft({ sending: true });
    const result = await run({ op: 'draft-briefs', conversation, goal: text });
    if (result === null) { setText(value => value === text ? '' : value); setMention(false); }
    patchDraft({ sending: false });
  }

  return <footer className="composer-area"><div className="composer-wrap">
    {firstChat && <FirstChat project={projectId} conversation={conversation} hasImage={files.some(file => Boolean(file.image))}
      run={run} send={send} openSettings={openSettings} close={() => setFirstChat(false)}/>}
    {planning && <ChoosePlanner conversation={conversation} goal={text} run={run}
      close={() => setPlanning(false)} started={() => { setText(value => value === text ? '' : value); setPlanning(false); setMention(false); }}/>}
    {mention && <div className="mention-menu" role="group" aria-label={t("Choose recipient")}>
      <button onClick={() => { patchDraft({ member: '', privateTurn: false }); setMention(false); input.current?.focus(); }}>{t("Team lead ·")} {lead?.name ?? t("Unassigned")}</button>
      {roster.map(item => <button key={item.id} onClick={() => choose(item)}><Avatar name={item.name}/>{item.name}<small>{item.role}</small></button>)}
    </div>}
    <div className="composer">
      <div className="composer-context">
        {directMember ? <span className="mode">{t('Private conversation')}</span> : <>
          <button className="recipient" type="button" aria-expanded={mention} onClick={() => setMention(!mention)}>@ {selected?.name ?? t(recipientMissing ? 'Recipient unavailable' : 'Team lead')}</button>
          {selected && <label className="check"><input type="checkbox" checked={privateTurn} onChange={event => patchDraft({ privateTurn: event.target.checked })}/>{t('Private turn')}</label>}
        </>}
      </div>
      <textarea ref={input} rows={2}
        aria-label={directMember ? t('Message to member') : t('Message to the team')} placeholder={stopped ? t("Resume the team to send a message") : t("Message the team…")}
        value={text} maxLength={16000} onChange={event => { setText(event.target.value); if (!directMember && event.target.value.endsWith('@')) setMention(true); }}
        onKeyDown={event => {
          if (event.key === 'Escape') setMention(false);
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (mention) setMention(false); else void send();
          }
        }}/>
      {files.length > 0 && <div className="attached">{files.map(file => <span className="file-chip" key={file.id}><AttachmentPreview artifact={file} run={run}/>{file.name}
        <IconButton name="close" label={`Remove ${file.name}`} onClick={() => setFiles(previous => previous.filter(item => item.id !== file.id))}/></span>)}</div>}
      <div className="composer-toolbar">
        {directMember && <ChatModelPicker thread={thread} member={directMember} run={run}/>}
        <IconButton name="attach" label={t('Attach a file or image')} disabled={files.length >= 4} onClick={() => {
          void run({ op: 'attachment', conversation }).then(value => { if (value) setFiles(previous => [...previous, value as Artifact].slice(0, 4)); });
        }}/>
        {window.aomDesktop && <Dictation run={run} insert={transcript => {
          setText(previous => [previous.trimEnd(), transcript].filter(Boolean).join('\n').slice(0, 16000));
          input.current?.focus();
        }}/>}
        {!directMember && <button className="button compact" type="button" disabled={!canPlan}
          onClick={() => setPlanning(true)}>{t('Plan project')}</button>}
        {!directMember && chief && <button className="button compact" type="button" title={t("Draft briefs from the text in the composer")}
          disabled={recipientMissing || !text.trim() || stopped || sending || files.length > 0 || privateTurn}
          onClick={() => void draft()}>{t("Draft team briefs")}</button>}
        {busy
          ? <IconButton name="stop" label={t('Stop this conversation')} className="send-button composer-stop"
            onClick={() => void run({ op: 'cancel-conversation', conversation })}/>
          : <IconButton name="send" label={t('Send message')} className="send-button"
            disabled={!canSend} onClick={() => void send()}/>}
      </div>
    </div>
    <div className="composer-hint">{demo ? t("Simulation · No live agent calls") : t("Enter to send · Shift+Enter for a new line")}</div>
  </div></footer>;
}

function OrganizationEvidence({ project, runs, run }: { project: string; runs: ProjectRun[]; run: Run }) {
  const [evidence, setEvidence] = useState<{ runs: ProjectRun[]; tasks: EvidenceTask[]; incomplete: boolean }>();
  useEffect(() => {
    if (!runs.length) return;
    let live = true;
    void run({ op: 'project-evidence', project }, () => {}).then(result => {
      const tasks = result && 'evidenceTasks' in result ? result.evidenceTasks : undefined;
      if (live) setEvidence({ runs, tasks: tasks ?? [], incomplete: !tasks });
    });
    return () => { live = false; };
  }, [project, run, runs]);
  return <ProjectEvidence runs={runs} tasks={evidence?.tasks ?? []}
    incomplete={runs.length > 0 && (evidence?.runs !== runs || evidence.incomplete)}/>;
}

function Organization({ project, roster, catalogs, checking, discover, run, setup, activity, children }: {
  project?: Project; roster: Member[]; catalogs: Partial<Record<Client, Discovery>>; checking: Client | null;
  discover: (client: Client) => Promise<void>; run: Run; setup: () => void; activity: string[]; children: React.ReactNode;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const selected = roster.find(member => member.id === editing);
  useEffect(() => setEditing(null), [project?.id]);
  const chart = new Map<string | null, Member[]>();
  for (const member of roster) {
    const supervisor = member.reportsTo ?? null;
    const reports = chart.get(supervisor);
    if (reports) reports.push(member);
    else chart.set(supervisor, [member]);
  }
  function branch(member: Member): React.ReactNode {
    const reports = chart.get(member.id) ?? [];
    const heading = `chart-member-${member.id}`;
    return <li key={member.id}>
      <section className="org-person roster-person">
        <div className="row"><Avatar name={member.name}/><div>
          <h3 id={heading}>{member.name}</h3>
          {!member.autoNameLocale && <p>{member.role} · {t(clients[member.client])}{member.model && ` · ${member.model}`}</p>}
          {(member.lead || activity.includes(member.id)) && <p className="row row-wrap">
            {member.lead && <span className="lead-label">{t('Lead')}</span>}
            {activity.includes(member.id) && <small>{t('Working')}</small>}
          </p>}
          {member.instructions && <details><summary>{t('Responsibilities')}</summary><p>{member.instructions}</p></details>}
        </div></div>
        <button className="button" aria-describedby={heading} onClick={() => setEditing(member.id)}>{t('Edit')}</button>
      </section>
      {reports.length > 0 && <ul>{reports.map(branch)}</ul>}
    </li>;
  }
  return <div className="page-content"><div className="page-title"><h1>{t("Organization")}</h1>
    {project && <button className="button primary" onClick={() => setEditing('new')}><Icon name="plus" size={16}/>{t("Add member")}</button>}</div>
    {!project ? <div className="inline-empty"><p>{t("Create a project to configure a team.")}</p><button className="button" onClick={setup}>{t("Create a project")}</button></div> : <>
      <p className="muted">{project.name} · {project.demo ? t("Simulated team") : t("Connected clients")}</p>
      {roster.length > 0 && <section className="project-work"><h3>{t('Reporting structure')}</h3>
        <ul className="org-chart roster-chart" aria-label={t('Organization chart')}>{chart.get(null)?.map(branch)}</ul>
      </section>}
      <section className="settings-item"><div><h3>{t("Chief assistant")}</h3><p>{t("Drafts role prompts and task briefs for your review.")}</p></div>
        <select className="field" aria-label={t("Chief assistant")} value={project.chief ?? ''} onChange={event => {
          void run({ op: 'chief', project: project.id, member: event.target.value || null });
        }}>
          <option value="">{t("Unassigned")}</option>
          {roster.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select>
      </section>
      {!roster.length && <p className="muted">{t("Add a member and designate a team lead.")}</p>}
      {children}
      {editing && <MemberEditor key={editing} project={project} member={selected} roster={roster}
        catalogs={catalogs} checking={checking} discover={discover} run={run} close={() => setEditing(null)}/>}
    </>}
  </div>;
}

function MemberEditor({ project, member, roster, renameOnly = false, catalogs, checking, discover, run, close }: {
  project: Project; member?: Member; roster: Member[]; renameOnly?: boolean; catalogs: Partial<Record<Client, Discovery>>; checking: Client | null;
  discover: (client: Client) => Promise<void>; run: Run; close: () => void;
}) {
  const first = roster.length === 0;
  const [value, setValue] = useState<MemberInput>(() => member
    ? { ...member, name: member.autoNameLocale ? '' : member.name }
    : { project: project.id, name: '', role: '', instructions: '',
      client: project.demo ? 'mock' : 'codex', model: '', effort: '', lead: first, canDelegate: first,
      reportsTo: roster.find(person => person.lead)?.id ?? null });
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const catalog = catalogs[value.client];
  const efforts = catalog?.models.find(model => model.id === value.model)?.efforts ?? [];
  const lines = new Map(roster.map(person => [person.id, person.reportsTo]));
  const reportOptions = roster.filter(person => canReportTo(lines, member?.id, person.id));
  const directReports = member && roster.some(person => person.reportsTo === member.id);
  const update = (fields: Partial<MemberInput>) => setValue(previous => ({ ...previous, ...fields }));
  const nameHint = useId();
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = modal.current;
    if (!dialog) return;
    dialog.showModal();
    const firstInput = dialog.querySelector('input');
    firstInput?.focus();
    if (renameOnly) firstInput?.select();
  }, [renameOnly]);
  return <dialog ref={modal} className="editor" onCancel={close}
    aria-label={renameOnly ? t('Rename member') : t('Member configuration')}><form onSubmit={event => {
    event.preventDefault();
    if (saving || confirmRemove) return;
    setSaving(true);
    setError('');
    void run({ op: 'member', data: { ...value, reportsTo: renameOnly ? undefined : value.reportsTo,
      autoNameLocale: value.autoNameLocale ?? currentLocale() } }, setError)
      .then(result => { setSaving(false); if (result) close(); });
  }}>
    <div className="editor-title"><h2>{renameOnly ? t('Rename member') : member ? t('Edit member') : t('Add member')}</h2><IconButton name="close" label={t("Close member editor")} onClick={close}/></div>
    <div className={renameOnly ? undefined : 'form-grid'}>
      {!renameOnly && <label>{t('Role')}<input required maxLength={120} value={value.role}
        onChange={event => update({ role: event.target.value })}/></label>}
      <div>
        <label>{t('Display name')}<input maxLength={memberNameLimit} value={value.name} aria-describedby={nameHint}
          placeholder={defaultMemberName(value.role, value.client, value.model, value.autoNameLocale ?? currentLocale())}
          onChange={event => update({ name: event.target.value })}/></label>
        <small id={nameHint} className="muted">{t('Leave blank to use the role and model.')}</small>
      </div>
    </div>
    {!renameOnly && <>
      <label>{t('Reports to')}<select value={value.reportsTo ?? ''} onChange={event => update({ reportsTo: event.target.value || null })}>
        <option value="">{t('No supervisor')}</option>
        {reportOptions.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>
      <RolePromptLibrary role={value.role} instructions={value.instructions} onApply={update}/>
      <label>{t('Responsibilities')}<textarea rows={3} maxLength={4000} value={value.instructions} onChange={event => update({ instructions: event.target.value })}/></label>
      <label>{t("Client")}<select value={value.client} onChange={event => update({ client: event.target.value as Client, model: '', effort: '' })}>
        {(project.demo ? ['mock'] as const : realClients).map(client => <option key={client} value={client}>{t(clients[client])}</option>)}
      </select></label>
      {!project.demo && <div className="row connection-line">
        <button type="button" className="button compact" disabled={checking !== null} onClick={() => void discover(value.client)}>
          {checking === value.client ? t("Checking…") : t("Refresh model options")}</button>
        <span className="muted">{catalog?.ready ? `${catalog.models.length} options` : catalog?.detail}</span></div>}
      <div className="form-grid"><label>{t("Model")}<select value={value.model} onChange={event => update({ model: event.target.value, effort: '' })}>
        <option value="">{t("Client default")}</option>{value.model && !catalog?.models.some(model => model.id === value.model) && <option value={value.model}>{value.model}</option>}
        {catalog?.models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label>
        <label>{t("Reasoning")}<select value={value.effort} onChange={event => update({ effort: event.target.value })}>
          <option value="">{t("Client default")}</option>{value.effort && !efforts.includes(value.effort) && <option value={value.effort}>{value.effort}</option>}
          {efforts.map(effort => <option key={effort} value={effort}>{effort}</option>)}</select></label></div>
      <label className="check"><input type="checkbox" checked={value.lead} onChange={event => update({ lead: event.target.checked })}/>{t("Team lead")}</label>
      <label className="check"><input type="checkbox" checked={value.canDelegate} onChange={event => update({ canDelegate: event.target.checked })}/>{t('Can assign tasks')}</label>
    </>}
    {error && <p className="error-banner" role="alert">{t(error)}</p>}
    {confirmRemove && member ? <>
      <p role="status">{t('Remove {member} from the roster?').replace('{member}', member.name)}{' '}
        {directReports && t(member.reportsTo ? 'Direct reports will move to this member’s supervisor.' : 'Direct reports will move to the top level.')}</p>
      <div className="editor-footer">
        <button type="button" className="button" disabled={saving} onClick={() => setConfirmRemove(false)}>{t('Cancel')}</button>
        <button type="button" className="button" disabled={saving} onClick={() => {
          setSaving(true);
          setError('');
          void run({ op: 'remove', id: member.id }, setError).then(result => { setSaving(false); if (result === null) close(); });
        }}>{t('Confirm removal')}</button>
      </div>
    </> : <div className="editor-footer">
      {member && !renameOnly && <button type="button" className="text-button" disabled={saving}
        onClick={() => setConfirmRemove(true)}>{t('Remove member')}</button>}
      <button className="button primary" disabled={saving} type="submit">{renameOnly ? t('Save name') : t('Save member')}</button>
    </div>}
  </form></dialog>;
}

function Setup({ organizations, run, close, created }: {
  organizations: Snapshot['organizations']; run: Run; close: () => void; created: (project: Project) => Promise<void>;
}) {
  const [org, setOrg] = useState(organizations[0]?.id ?? '');
  const [name, setName] = useState('');
  const [orgName, setOrgName] = useState('');
  const [simulation, setSimulation] = useState(!window.aomDesktop);
  const [emptyRoster, setEmptyRoster] = useState(false);
  const [working, setWorking] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => { modal.current?.showModal(); }, []);
  return <dialog ref={modal} className="editor setup" onCancel={close} aria-label={t("Create project")}><form onSubmit={event => {
    event.preventDefault();
    setWorking(true);
    void (async () => {
      try {
        const organization = org || (await run({ op: 'organization', name: orgName }) as { id: string } | undefined)?.id;
        if (!organization) return;
        setOrg(organization);
        const project = await run({ op: 'project', organization, name, demo: simulation, emptyRoster, locale: currentLocale() }) as Project | null | undefined;
        if (project) await created(project);
      } finally { setWorking(false); }
    })();
  }}>
    <div className="editor-title"><h2>{t("Create a project")}</h2><IconButton name="close" label={t("Close setup")} onClick={close}/></div>
    {organizations.length > 0 && <label>{t("Organization")}<select value={org} onChange={event => setOrg(event.target.value)}>
      <option value="">{t("New organization")}</option>{organizations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
    {!org && <label>{t("Organization name")}<input autoFocus required maxLength={100} value={orgName} onChange={event => setOrgName(event.target.value)}/></label>}
    <label>{t("Project name")}<input required maxLength={100} value={name} onChange={event => setName(event.target.value)}/></label>
    <label className="check"><input type="checkbox" checked={simulation} onChange={event => setSimulation(event.target.checked)}/>{t("Use a simulated team")}</label>
    {simulation && <label className="check"><input type="checkbox" checked={emptyRoster} onChange={event =>
      setEmptyRoster(event.target.checked)}/>{t("Start with an empty roster")}</label>}
    <p className="muted">{simulation ? t("Simulation makes no provider calls.") : t("Studio will ask you to choose the project folder.")}</p>
    <div className="editor-footer"><button className="button primary" disabled={working}>{working ? t("Creating…") : t("Create project")}</button></div>
  </form></dialog>;
}

void startWeb().then(() => createRoot(document.getElementById('root')!).render(<App/>));
