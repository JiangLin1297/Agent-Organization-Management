import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Command, Conversation, Member, Project, Result, Snapshot } from '../shared/domain.js';
import { ChatModelPicker } from './chat-model.js';
import { Icon } from './icons.js';
import { t } from './i18n.js';
import { ContextMenu, type MenuAnchor } from './member-menu.js';

type Run = (command: Command, reportError?: (message: string) => void) => Promise<Result | undefined>;
type SidebarItem = { kind: 'project'; project: Project } | { kind: 'conversation'; thread: Conversation };
type Menu = { item: SidebarItem; anchor: MenuAnchor };
type Editor = { item: SidebarItem; sectionOnly?: boolean };

export function conversationTitle(thread: Conversation, roster: Member[]) {
  if (thread.customName) return thread.name;
  if (thread.directMember) return roster.find(member => member.id === thread.directMember)?.name ?? thread.name;
  return thread.name === 'New conversation' ? t(thread.name) : thread.name;
}

export function SidebarItems({ data, projectId, conversationId, chatting, roster, create, selectProject, selectConversation, run }: {
  data: Snapshot; projectId: string; conversationId: string; chatting: boolean; roster: Member[];
  create: ReactNode; selectProject: (id: string) => void; selectConversation: (id: string) => void; run: Run;
}) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [sectionsOpen, setSectionsOpen] = useState(false);
  const [settingsThread, setSettingsThread] = useState<Conversation | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const dismiss = useCallback(() => setMenu(null), []);
  const projects = data.projects.filter(project => !project.archived);
  const conversations = data.conversations.filter(thread => thread.project === projectId && !thread.archived)
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));

  function itemButton(item: SidebarItem, title: string, selected: boolean, icon: string, activate: () => void, pinned?: boolean) {
    const openMenu = (trigger: HTMLButtonElement, x?: number, y?: number) => {
      const bounds = trigger.getBoundingClientRect();
      setSectionsOpen(false);
      setMenu({ item, anchor: { trigger, x: x || bounds.left, y: y || bounds.bottom } });
    };
    const id = item.kind === 'project' ? item.project.id : item.thread.id;
    return <button key={id} type="button" className={selected ? 'selected' : ''} title={title}
      onClick={activate} onContextMenu={event => {
        event.preventDefault();
        openMenu(event.currentTarget, event.clientX, event.clientY);
      }} onKeyDown={event => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          openMenu(event.currentTarget);
        }
      }}>
      <Icon name={icon} size={16}/><span>{title}</span>{pinned && <Icon name="pin" size={13}/>}
    </button>;
  }

  const projectButton = (project: Project) => itemButton({ kind: 'project', project }, project.name,
    project.id === projectId, 'folder', () => selectProject(project.id), project.pinned);
  const sections = (project: Project) => [...new Set(projects.filter(other => other.organization === project.organization)
    .map(other => other.section).filter((section): section is string => Boolean(section)))];

  function perform(command: Command) {
    menu?.anchor.trigger.focus();
    dismiss();
    void run(command);
  }

  function openEditor(item: SidebarItem, sectionOnly = false) {
    menu?.anchor.trigger.focus();
    dismiss();
    setEditor({ item, sectionOnly });
  }

  return <div className="navigation-list">
    <div className="section-label">{t('Projects')}{create}</div>
    {projects.some(project => project.pinned) && <div className="org-group">
      <div className="org-name">{t('Pinned projects')}</div>
      {projects.filter(project => project.pinned).map(projectButton)}
    </div>}
    {data.organizations.map(org => {
      const unpinned = projects.filter(project => project.organization === org.id && !project.pinned);
      if (!unpinned.length) return null;
      const names = [...new Set(unpinned.map(project => project.section || ''))];
      return <div className="org-group" key={org.id}>
        <div className="org-name">{org.name}</div>
        {names.map(section => <div className={section ? 'navigation-section' : undefined} key={section}>
          {section && <div className="org-name">{section}</div>}
          {unpinned.filter(project => (project.section || '') === section).map(projectButton)}
        </div>)}
      </div>;
    })}
    <div className="section-label history-label">{t('Conversations')}</div>
    {conversations.map(thread => itemButton({ kind: 'conversation', thread }, conversationTitle(thread, roster),
      thread.id === conversationId && chatting, thread.directMember ? 'person' : 'chat',
      () => selectConversation(thread.id), thread.pinned))}

    {menu && <ContextMenu key={sectionsOpen ? 'sections' : 'actions'} anchor={menu.anchor} dismiss={dismiss}
      label={t(sectionsOpen ? 'Project section' : menu.item.kind === 'project' ? 'Project actions' : 'Conversation actions')}>
      {menu.item.kind === 'project' ? (() => {
        const project = menu.item.project;
        if (sectionsOpen) return <>
          <MenuItem icon="arrow" label="Back to project actions" action={() => setSectionsOpen(false)}/>
          <MenuItem icon="folder" label="No section" action={() => perform({ op: 'update-project', project: project.id, changes: { section: null } })}/>
          {sections(project).map(section => <MenuItem key={section} icon="folder" label={section} literal
            action={() => perform({ op: 'update-project', project: project.id, changes: { section } })}/>)}
          <MenuItem icon="plus" label="New section" action={() => openEditor(menu.item, true)}/>
        </>;
        return <>
          <MenuItem icon="pin" label={project.pinned ? 'Unpin project' : 'Pin project'}
            action={() => perform({ op: 'update-project', project: project.id, changes: { pinned: !project.pinned } })}/>
          <MenuItem icon="settings" label="Project settings" action={() => openEditor(menu.item)}/>
          <MenuItem icon="folder" label="Project section" next action={() => setSectionsOpen(true)}/>
          <div className="menu-separator" role="separator"/>
          <MenuItem icon="archive" label="Remove from sidebar"
            action={() => perform({ op: 'update-project', project: project.id, changes: { archived: true } })}/>
        </>;
      })() : <>
        <MenuItem icon="pin" label={menu.item.thread.pinned ? 'Unpin conversation' : 'Pin conversation'}
          action={() => { if (menu.item.kind === 'conversation') perform({
            op: 'update-conversation', conversation: menu.item.thread.id, changes: { pinned: !menu.item.thread.pinned },
          }); }}/>
        <MenuItem icon="settings" label="Conversation settings" action={() => {
          if (menu.item.kind === 'conversation') setSettingsThread(menu.item.thread);
          dismiss();
        }}/>
        <MenuItem icon="edit" label="Rename conversation" action={() => openEditor(menu.item)}/>
        <div className="menu-separator" role="separator"/>
        <MenuItem icon="archive" label="Archive conversation"
          action={() => { if (menu.item.kind === 'conversation') perform({
            op: 'update-conversation', conversation: menu.item.thread.id, changes: { archived: true },
          }); }}/>
      </>}
    </ContextMenu>}
    {settingsThread && <ConversationSettings thread={data.conversations.find(item => item.id === settingsThread.id) ?? settingsThread}
      member={data.members.find(item => item.id === settingsThread.directMember)} run={run} close={() => setSettingsThread(null)}/>}
    {editor && <SidebarEditor editor={editor} roster={roster} run={run} close={() => setEditor(null)}/>}
  </div>;
}

function ConversationSettings({ thread, member, run, close }: { thread: Conversation; member?: Member; run: Run; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="editor" aria-label={t('Conversation settings')} onCancel={close}>
    <h2>{t('Conversation settings')}</h2>
    {thread.directMember ? <><p>{t('Chat model')}</p><ChatModelPicker thread={thread} member={member} run={run}/></>
      : <p>{t('Model selection is available in direct conversations.')}</p>}
    <div className="editor-footer"><button className="button" onClick={close}>{t('Close')}</button></div>
  </dialog>;
}

function MenuItem({ icon, label, literal, next, action }: {
  icon: string; label: string; literal?: boolean; next?: boolean; action: () => void;
}) {
  return <button type="button" role="menuitem" tabIndex={-1} onClick={action}>
    <Icon name={icon} size={16}/>{literal ? label : t(label)}{next && <span className="menu-next"><Icon name="arrow" size={13}/></span>}
  </button>;
}

function SidebarEditor({ editor, roster, run, close }: { editor: Editor; roster: Member[]; run: Run; close: () => void }) {
  const project = editor.item.kind === 'project' ? editor.item.project : undefined;
  const thread = editor.item.kind === 'conversation' ? editor.item.thread : undefined;
  const [name, setName] = useState(project?.name ?? (thread ? conversationTitle(thread, roster) : ''));
  const [section, setSection] = useState(editor.sectionOnly ? '' : project?.section ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = t(editor.sectionOnly ? 'New section' : project ? 'Project settings' : 'Rename conversation');
  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector('input')?.select();
  }, []);
  return <dialog ref={dialog} className="editor" aria-label={title} onCancel={close}><form onSubmit={event => {
    event.preventDefault();
    const command = project ? { op: 'update-project', project: project.id,
      changes: { ...(editor.sectionOnly ? {} : { name }), section: section.trim() || null } } as const
      : thread ? { op: 'update-conversation', conversation: thread.id, changes: { name } } as const : undefined;
    if (!command) return;
    setSaving(true);
    void run(command, setError).then(result => { if (result) close(); else setSaving(false); });
  }}>
    <h2>{title}</h2>
    {!editor.sectionOnly && <label>{t(project ? 'Project name' : 'Conversation name')}
      <input required maxLength={100} value={name} onChange={event => setName(event.target.value)}/></label>}
    {project && <label>{t('Project section')}
      <input maxLength={100} required={editor.sectionOnly} value={section} onChange={event => setSection(event.target.value)}/></label>}
    {project && !editor.sectionOnly && <p className="storage-path muted">{project.root}</p>}
    {error && <p role="alert" className="error-banner">{t(error)}</p>}
    <div className="editor-footer">
      <button type="button" className="button" onClick={close}>{t('Cancel')}</button>
      <button type="submit" className="button primary" disabled={saving || !(editor.sectionOnly ? section.trim() : name.trim())}>{t('Save changes')}</button>
    </div>
  </form></dialog>;
}

export function SidebarArchive({ data, run }: { data: Snapshot; run: Run }) {
  const projects = data.projects.filter(project => project.archived);
  const threads = data.conversations.filter(thread => thread.archived);
  if (!projects.length && !threads.length) return null;
  return <section className="settings-item connection-card" aria-label={t('Archived items')}>
    <h3>{t('Archived items')}</h3>
    {projects.map(project => <div className="archive-row" key={project.id}><span>{project.name}</span>
      <button className="button compact" onClick={() => void run({ op: 'update-project', project: project.id, changes: { archived: false } })}>
        {t('Restore project')}</button></div>)}
    {threads.map(thread => <div className="archive-row" key={thread.id}>
      <span>{conversationTitle(thread, data.members)}</span>
      <button className="button compact" onClick={() => void run({ op: 'update-conversation', conversation: thread.id, changes: { archived: false } })}>
        {t('Restore conversation')}</button></div>)}
  </section>;
}
