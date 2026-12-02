import { defaultMemberName, type StudioLocale } from '../shared/language.js';
import { createHash, randomUUID } from 'node:crypto';
import { openSync, closeSync, fstatSync, ftruncateSync, lstatSync, opendirSync, readSync, constants, mkdirSync, realpathSync, writeFileSync, writeSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative } from 'node:path';
import { briefs as briefSchema, type BriefEntry } from '../shared/domain.js';
import { realClients } from '../shared/connections.js';
import { canReportTo } from '../shared/reporting.js';
import type { Candidate, CandidateSelection, OrgTemplate, ProjectPlan } from '../shared/project-run.js';
import { ProjectWork } from './project-run.js';
import { resultHandoff } from './result-handoff.js';
import type { Adapter } from './adapter.js';
import { canProposeProjectFileEdit, tools, type ProjectFileEdit, type ToolName } from './tools.js';
import { Store } from './store.js';
import type {
  Approval, Artifact, Client, Conversation, Discovery, Member, MemberInput, Message, Project, ProjectFileEditOutcome, ResultStatus, Snapshot, Task,
} from '../shared/domain.js';

const MAX_DEPTH = 4;
const MAX_TURNS = 12;
const MAX_CONCURRENT = 3;
const MAX_BYTES = 64 * 1024;
const MAX_DIRECTORY_ENTRIES = 100;
const MAX_DIRECTORY_SCAN = 1_024;
const TERMINAL: readonly Task['status'][] = ['done', 'failed', 'cancelled', 'interrupted'];
const isTerminal = (status: Task['status']): status is ResultStatus => TERMINAL.includes(status);
const HISTORY_LIMIT = 6;
const HISTORY_TEXT_LIMIT = 1_200;
const textExtensions = new Set(['.md', '.txt', '.csv', '.json', '.ts', '.js', '.py', '.log', '.yaml', '.yml']);
const limit = (text: string) => text.slice(0, 32_000);
const projectMessage = (message: Message) => ({ sender: message.sender, text: message.text.slice(0, HISTORY_TEXT_LIMIT) });
const noFollow = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const textFileRequirement = 'Choose a UTF-8 text file under 64 KiB.';

function readOpenFileBounded(fd: number, size: number, maximum: number, description: string) {
  if (size > maximum) throw new Error(description);
  const buffer = Buffer.alloc(size + 1);
  let length = 0;
  while (length < buffer.length) {
    const count = readSync(fd, buffer, length, buffer.length - length, length);
    if (!count) break;
    length += count;
  }
  if (length !== size) throw new Error('The selected file changed while being read. Choose it again.');
  return buffer.subarray(0, length);
}

function readFileBounded(path: string, maximum: number, description: string) {
  const entry = lstatSync(path);
  if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('Choose a regular file.');
  const fd = openSync(path, constants.O_RDONLY | noFollow);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino) throw new Error(description);
    return readOpenFileBounded(fd, stat.size, maximum, description);
  } finally { closeSync(fd); }
}

function readText(path: string) {
  const buffer = readFileBounded(path, MAX_BYTES, textFileRequirement);
  if (buffer.includes(0)) throw new Error(textFileRequirement);
  return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
}

type FileIdentity = ReturnType<typeof editFileIdentity>;
const editFileIdentity = (path: string) => lstatSync(path, { bigint: true });
const sameEditFile = (left: FileIdentity, right: FileIdentity) => right.isFile() && right.nlink === 1n &&
  left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
  left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function readEditFile(fd: number, expected: FileIdentity) {
  if (!sameEditFile(expected, fstatSync(fd, { bigint: true }))) throw new Error('The selected file changed.');
  const bytes = readOpenFileBounded(fd, Number(expected.size), MAX_BYTES, textFileRequirement);
  if (!sameEditFile(expected, fstatSync(fd, { bigint: true }))) throw new Error('The selected file changed.');
  return bytes;
}

function writeEditFile(fd: number, content: Buffer) {
  let offset = 0;
  while (offset < content.length) {
    const written = writeSync(fd, content, offset, content.length - offset, offset);
    if (!written) throw new Error('The file write stopped early.');
    offset += written;
  }
  ftruncateSync(fd, content.length);
}

type FileEditReceipt = { path: string; outcome: ProjectFileEditOutcome | 'denied' };

function unsafeProjectPathPart(part: string) {
  return !part || part.startsWith('.') || part.includes(':') ||
    Array.from(part).some(character => character.charCodeAt(0) < 32) ||
    (process.platform === 'win32' && /[. ]$/.test(part));
}

function privateDirectoryEntry(name: string) {
  const separated = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2');
  return unsafeProjectPathPart(name) || name.includes('\\') ||
    /(?:^|[_. -])(?:api[_.-]?keys?|auth|credentials?|passwords?|private|secrets?|tokens?)(?:$|[_. -])/i.test(separated) ||
    /^(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:$|\.)|keychain(?:$|\.)|service[_-]account(?:$|[_.-]))/i.test(separated) ||
    /\.(?:key|pem|pfx|p12|ppk|jks|kdbx)$/i.test(name);
}

function listDirectory(path: string) {
  const directory = opendirSync(path);
  const entries: { name: string; kind: 'directory' | 'file' }[] = [];
  let truncated = true;
  try {
    for (let scanned = 0; scanned < MAX_DIRECTORY_SCAN; scanned++) {
      const entry = directory.readSync();
      if (!entry) {
        truncated = false;
        break;
      }
      if (privateDirectoryEntry(entry.name) || (!entry.isDirectory() && !entry.isFile())) continue;
      if (entries.length === MAX_DIRECTORY_ENTRIES) break;
      entries.push({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' });
    }
  } finally { directory.closeSync(); }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  return { entries, truncated };
}

const imageLimit = 5 * 1024 * 1024;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function boundedDimensions(width: number, height: number) {
  return width > 0 && height > 0 && width * height <= 16_000_000;
}

function jpegHasBoundedDimensions(bytes: Buffer) {
  if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216) return false;
  let position = 2;
  while (position + 4 <= bytes.length && bytes[position] === 255) {
    while (position < bytes.length && bytes[position] === 255) position++;
    const marker = bytes[position++];
    if (marker === 0xd9 || marker === 0xda || position + 2 > bytes.length) return false;
    const size = bytes.readUInt16BE(position);
    if (size < 2 || position + size > bytes.length) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      return size >= 8 && boundedDimensions(bytes.readUInt16BE(position + 5), bytes.readUInt16BE(position + 3));
    }
    position += size;
  }
  return false;
}


export class Runtime {
  private paused = false;
  private scheduled = false;
  private quitting = false;
  private active = new Map<string, { controller: AbortController; member: string; conversation: string; text: string }>();
  private approvalCalls = new Map<string, Map<string, string>>();
  private fileEditCalls = new Map<string, Map<string, { edit: ProjectFileEdit; receipt: Promise<FileEditReceipt> }>>();
  private answers = new Map<string, (allow: boolean) => void>();
  private catalogs = new Map<Client, Discovery>();
  private projectWork: ProjectWork;

  constructor(
    readonly db: Store,
    private adapters: Partial<Record<Client, Adapter>>,
    private artifactRoot: string,
    private changed: () => void = () => {},
    private timeout = 180_000,
  ) {
    this.projectWork = new ProjectWork(db, timeout, {
      notice: (task, text) => this.message(task, 'progress', 'Studio', text),
      deliver: (task, summary, outputs, assembledLocally) => {
        const artifactIds = outputs.map((entry, index) => this.writeArtifact(
          task.conversation, `deliverable-${index + 1}.md`, '# ' + entry.title + '\n\n' + entry.text.slice(0, 16_000),
        ).id);
        this.message(task, 'result', assembledLocally ? 'Studio' : this.projectWork.member(task)?.name ?? 'Project manager', summary,
          assembledLocally ? undefined : task.member, undefined, artifactIds);
      },
    });
    mkdirSync(artifactRoot, { recursive: true, mode: 0o700 });
    db.atomic(() => {
      for (const task of db.all('tasks')) {
        if (!TERMINAL.includes(task.status)) {
          db.put('tasks', { ...task, status: 'interrupted', error: 'Studio restarted. Review before retrying.' }, task.conversation);
        }
      }
      this.projectWork.recover();
      for (const approval of db.all('approvals')) {
        if (approval.status === 'pending') db.put('approvals', { ...approval, status: 'expired' }, approval.conversation);
      }
    });
  }

  snapshot(conversation?: string): Snapshot {
    return {
      organizations: this.db.all('organizations'), projects: this.db.all('projects'),
      conversations: this.db.all('conversations'), members: this.db.all('members'),
      tasks: conversation ? this.db.all('tasks', conversation) : [],
      messages: conversation ? this.db.all('messages', conversation) : [],
      projectRuns: this.db.all('runs'),
      approvals: conversation ? this.db.all('approvals', conversation) : [],
      artifacts: conversation ? this.db.all('artifacts', conversation) : [],
      stopped: this.paused,
      activity: [...this.active.values()].map(run => run.member),
      streams: [...this.active].filter(([, run]) => run.conversation === conversation && run.text)
        .map(([task, run]) => ({ task, conversation: run.conversation, member: run.member, text: run.text })),
    };
  }

  projectEvidence(project: string) {
    const runs = this.db.all('runs').filter(run => run.project === project);
    const ids = new Set(runs.map(run => run.id));
    const conversations = new Set(runs.map(run => run.conversation));
    const evidenceTasks = [...conversations].flatMap(conversation => this.db.all('tasks', conversation)
      .filter(task => task.flow && ids.has(task.flow.run))
      .map(({ id, flow, status, result, usage, adapterStarted, providerRef }) => ({
        id, conversation, flow, status, usage, adapterStarted: adapterStarted ?? (providerRef ? true : undefined),
        result: flow?.stage === 'review' ? result : undefined,
      })));
    return { evidenceTasks };
  }

  async discover(client: Client) {
    const result = await this.adapter(client).discover();
    this.catalogs.set(client, result);
    return result;
  }

  async testConnection(client: Client) {
    const adapter = this.adapter(client);
    if (!adapter.test) throw new Error('This client does not offer an independent test request.');
    await adapter.test();
    const catalog = await this.discover(client);
    return { ...catalog, detail: client === 'a2a' ? 'Live test message succeeded. This agent cannot call AOM tools.' : 'Live test message succeeded. Tool use can be verified by running a team task.' };
  }

  invalidate(client: Client) { this.catalogs.delete(client); }

  private adapter(client: Client) {
    const adapter = this.adapters[client];
    if (!adapter) throw new Error('The selected provider is unavailable.');
    return adapter;
  }

  async projectOptions(conversation: string, requestedClients?: Client[], direct = false): Promise<{ candidates: Candidate[] }> {
    const { project, thread } = this.scope(conversation);
    if (thread.directMember && !direct) throw new Error('Use a team conversation to plan a project.');
    if (direct && !thread.directMember) throw new Error('Choose a direct conversation.');
    const options: Client[] = project.demo ? ['mock'] : requestedClients ? requestedClients.filter(client => client !== 'mock') : [...realClients];
    const results = await Promise.allSettled(options.map(async client => ({
      client, catalog: await this.discover(client),
    })));
    const candidates: Candidate[] = [];
    for (const result of results) {
      if (result.status !== 'fulfilled' || !result.value.catalog.ready) continue;
      const { client, catalog } = result.value;
      const models = catalog.models;
      const entries = client === 'mock' ? [{ id: '', name: 'Simulation' }] : client === 'codex' || !models.length
        ? [{ id: '', name: 'Client default' }, ...models] : models;
      for (const model of entries) candidates.push({
        key: 'model-' + candidates.length, client, model: model.id, label: model.name,
      });
    }
    return { candidates };
  }

  async chatModelOptions(conversation: string, requestedClients?: Client[]) {
    return this.projectOptions(conversation, requestedClients, true);
  }

  async setChatModel(conversation: string, selection: { client: Client; model: string } | null) {
    const { project, thread } = this.scope(conversation);
    if (!thread.directMember) throw new Error('Choose a direct conversation.');
    if (selection) {
      const { candidates } = await this.chatModelOptions(conversation, [selection.client]);
      if (!candidates.some(item => item.client === selection.client && item.model === selection.model)) {
        throw new Error('This chat model is no longer available. Check your connections.');
      }
    }
    const current = this.scope(conversation).thread;
    const updated = this.db.put('conversations', { ...current, chatModel: selection ?? undefined }, project.id);
    this.changed();
    return updated;
  }

  async planProject(conversation: string, goal: string, client: Client, model: string, locale: StudioLocale = 'en', selection?: CandidateSelection[]) {
    this.ensureRunning();
    const { project } = this.scope(conversation);
    const { candidates } = await this.projectOptions(conversation);
    this.ensureRunning();
    const planner = candidates.find(item => item.client === client && item.model === model);
    if (!planner) throw new Error('The selected project planner is unavailable. Check its connection.');
    this.projectWork.start(conversation, project.id, goal, planner, this.shortlist(candidates, selection), locale);
    this.schedule();
  }

  async templateProject(conversation: string, goal: string, template: OrgTemplate, locale: StudioLocale = 'en', selection?: CandidateSelection[]) {
    this.ensureRunning();
    const { project } = this.scope(conversation);
    const clients = selection && [...new Set(selection.map(choice => choice.client))];
    const { candidates } = await this.projectOptions(conversation, clients);
    this.ensureRunning();
    this.projectWork.fromTemplate(conversation, project.id, goal, template, this.shortlist(candidates, selection), locale);
    this.changed();
  }

  private shortlist(candidates: Candidate[], selection?: CandidateSelection[]) {
    let shortlist = candidates;
    if (selection !== undefined) {
      if (!selection.length || selection.length > 1000) throw new Error('Select at least one available team model.');
      shortlist = selection.map(choice => {
        const match = candidates.find(item => item.client === choice.client && item.model === choice.model);
        if (!match) throw new Error('A selected team model is unavailable. Check its connection.');
        return match;
      });
      if (new Set(shortlist.map(item => item.key)).size !== shortlist.length) throw new Error('Select each team model only once.');
    }
    return shortlist;
  }

  async repeatProject(conversation: string, run: string) {
    this.ensureRunning();
    const source = this.projectWork.repeatSource(conversation, run);
    const { candidates } = await this.projectOptions(conversation, [...new Set(source.candidates.map(item => item.client))]);
    this.ensureRunning();
    this.projectWork.repeat(conversation, run, candidates);
    this.changed();
  }

  async approveProject(conversation: string, run: string, plan: ProjectPlan, budget: number, localHandoff?: boolean, staffing?: Record<string, string>, goal?: string, parallel?: boolean) {
    this.ensureRunning();
    const current = this.db.get('runs', run);
    if (!current || current.conversation !== conversation || current.status !== 'approval') {
      throw new Error('This plan is outside the conversation or no longer awaits approval.');
    }
    const keys = new Set(plan.members.map(member => member.candidate));
    const clients = [...new Set(current.candidates.filter(item => keys.has(item.key)).map(item => item.client))];
    const { candidates } = await this.projectOptions(conversation, clients);
    this.ensureRunning();
    this.projectWork.approval(conversation, run, plan, budget, candidates, localHandoff, staffing, goal, parallel);
    this.schedule();
  }

  retryProjectStage(conversation: string, run: string, task: string) {
    this.ensureRunning();
    this.projectWork.retryStage(conversation, run, task);
    this.schedule();
  }

  recordDeliveryDecision(conversation: string, run: string, data: unknown) {
    this.projectWork.recordDeliveryDecision(conversation, run, data);
    this.changed();
  }

  cancelProject(conversation: string, run: string) {
    for (const id of this.projectWork.cancel(conversation, run)) this.cancel(id);
    this.changed();
  }

  organization(name: string) {
    const organization = this.db.put('organizations', { id: randomUUID(), name });
    this.changed();
    return organization;
  }

  project(organization: string, name: string, root: string, demo: boolean, emptyRoster = false, locale: StudioLocale = 'en'): Project {
    if (!this.db.get('organizations', organization)) throw new Error('Organization not found.');
    const rootPath = realpathSync(root);
    const project = this.db.atomic(() => {
      const project = this.db.put('projects', { id: randomUUID(), organization, name, root: rootPath, demo }, organization);
      this.db.put('conversations', { id: randomUUID(), project: project.id, name: 'New conversation' }, project.id);
      if (demo && !emptyRoster) {
        const chief = randomUUID();
        const common = { project: project.id, instructions: '', client: 'mock', model: '', effort: '' } as const;
        const leadRole = locale === 'zh-CN' ? '团队负责人' : 'Team lead';
        const workerRole = locale === 'zh-CN' ? '研究专员' : 'Research partner';
        this.db.put('members', { ...common, id: chief, name: defaultMemberName(leadRole, 'mock', '', locale),
          role: leadRole, autoNameLocale: locale, canDelegate: true, lead: true, reportsTo: null }, project.id);
        this.db.put('members', { ...common, id: randomUUID(), name: defaultMemberName(workerRole, 'mock', '', locale),
          role: workerRole, autoNameLocale: locale, canDelegate: false, lead: false, reportsTo: chief }, project.id);
        project.chief = chief;
        this.db.put('projects', project, organization);
      }
      return project;
    });
    this.changed();
    return project;
  }

  conversation(project: string, name: string): Conversation {
    if (!this.db.get('projects', project)) throw new Error('Project not found.');
    const row = this.db.put('conversations', { id: randomUUID(), project, name }, project);
    this.changed();
    return row;
  }

  updateProject(id: string, changes: Partial<Pick<Project, 'name' | 'section' | 'pinned' | 'archived'>>): Project {
    const project = this.db.get('projects', id);
    if (!project) throw new Error('Project not found.');
    if (changes.archived && this.db.all('conversations', id).some(thread => this.hasActiveWork(thread.id))) {
      throw new Error('Finish or stop the active work before archiving.');
    }
    const updated = this.db.put('projects', { ...project, ...changes }, project.organization);
    this.changed();
    return updated;
  }

  updateConversation(id: string, changes: Partial<Pick<Conversation, 'name' | 'pinned' | 'archived'>>): Conversation {
    const thread = this.db.get('conversations', id);
    if (!thread) throw new Error('Conversation not found.');
    if (changes.archived && this.hasActiveWork(id)) throw new Error('Finish or stop the active work before archiving.');
    const updated = this.db.put('conversations', {
      ...thread, ...changes, customName: changes.name ? true : thread.customName,
    }, thread.project);
    this.changed();
    return updated;
  }

  private hasActiveWork(conversation: string) {
    return this.db.all('tasks', conversation).some(task => task.status === 'queued' || task.status === 'running');
  }

  memberConversation(project: string, memberId: string): Conversation {
    const member = this.db.get('members', memberId);
    if (!member || member.project !== project) throw new Error('Member not found in this project.');
    const existing = this.db.all('conversations', project).find(thread => thread.directMember === memberId);
    if (existing) return existing.archived ? this.updateConversation(existing.id, { archived: false }) : existing;
    const thread = this.db.put('conversations', {
      id: randomUUID(), project, name: member.name, directMember: memberId,
    }, project);
    this.changed();
    return thread;
  }

  saveMember(input: MemberInput, onlyIfEmpty = false) {
    const project = this.db.get('projects', input.project);
    if (!project || project.demo !== (input.client === 'mock')) throw new Error('Client is incompatible with this project mode.');
    const previous = input.id ? this.db.get('members', input.id) : undefined;
    if (input.id && (!previous || previous.project !== project.id)) throw new Error('Member not found.');
    if (previous && this.memberBusy(previous.id)) throw new Error('Cancel or finish this member’s tasks before editing.');
    const settingsChanged = !previous || previous.client !== input.client || previous.model !== input.model || previous.effort !== input.effort;
    if (settingsChanged && (input.model || input.effort)) {
      const catalog = this.catalogs.get(input.client);
      const model = catalog?.models.find(model => model.id === input.model);
      if (!catalog?.ready || !model || (input.effort && !model.efforts.includes(input.effort))) {
        throw new Error('Refresh the client catalog and select a supported model and effort.');
      }
    }
    const member = this.db.atomic(() => {
      const roster = this.db.all('members', project.id);
      if (onlyIfEmpty && roster.length) throw new Error('The team already has an employee. Choose a recipient.');
      const reportsTo = input.reportsTo === undefined ? previous?.reportsTo ?? null : input.reportsTo;
      if (reportsTo && !canReportTo(new Map(roster.map(person => [person.id, person.reportsTo])), input.id, reportsTo)) {
        throw new Error('Choose a supervisor in this project without creating a reporting cycle.');
      }
      if (input.lead) {
        for (const other of roster) {
          if (other.lead && other.id !== input.id) this.db.put('members', { ...other, lead: false }, project.id);
        }
      }
      const autoNameLocale = !input.name.trim() ? input.autoNameLocale ?? previous?.autoNameLocale ?? 'en' : undefined;
      const name = autoNameLocale ? defaultMemberName(input.role, input.client, input.model, autoNameLocale) : input.name;
      return this.db.put('members', { ...input, name, autoNameLocale, reportsTo, id: input.id ?? randomUUID() }, project.id);
    });
    this.changed();
    return member;
  }

  setChief(id: string, memberId: string | null) {
    const project = this.db.get('projects', id);
    if (!project || (memberId && this.db.get('members', memberId)?.project !== id)) {
      throw new Error('Select a chief assistant in this project.');
    }
    this.db.put('projects', { ...project, chief: memberId ?? undefined }, project.organization);
    this.changed();
  }

  removeMember(id: string) {
    if (this.memberBusy(id)) throw new Error('Cancel or finish this member’s tasks before removing the member.');
    this.db.atomic(() => {
      const member = this.db.get('members', id);
      const project = member && this.db.get('projects', member.project);
      if (project?.chief === id) this.db.put('projects', { ...project, chief: undefined }, project.organization);
      if (member) {
        for (const report of this.db.all('members', member.project)) {
          if (report.reportsTo === id) this.db.put('members', { ...report, reportsTo: member.reportsTo ?? null }, member.project);
        }
      }
      this.db.removeMember(id);
    });
    this.changed();
  }

  draftBriefs(conversation: string, goal: string) {
    this.ensureRunning();
    const { project, members, thread } = this.scope(conversation);
    if (thread.directMember) throw new Error('Use a team conversation to draft team briefs.');
    const chief = members.find(item => item.id === project.chief);
    if (!chief || members.length < 2) throw new Error('Select a chief assistant and add at least one teammate.');
    const id = randomUUID();
    const task: Task = { id, conversation, member: chief.id, trace: id, path: [chief.id],
      reason: 'briefing', text: goal, attachments: [], private: false, status: 'queued',
      deadline: Date.now() + this.timeout, attempt: 1 };
    this.db.atomic(() => {
      this.db.put('tasks', task, conversation);
      this.message(task, 'user', 'You', goal, undefined, chief.name);
    });
    this.schedule();
    return task;
  }

  dispatchBriefs(conversation: string, id: string, entries: BriefEntry[], saveRoles: boolean) {
    this.ensureRunning();
    const accepted = briefSchema.parse(entries);
    const { members } = this.scope(conversation);
    const draft = this.db.get('tasks', id);
    if (!draft || draft.conversation !== conversation || draft.reason !== 'briefing' ||
      draft.status !== 'done' || !draft.briefs || draft.dispatched) throw new Error('This draft is unavailable or was already dispatched.');
    const chief = members.find(item => item.id === draft.member);
    if (!chief) throw new Error('The draft assistant is no longer a member.');
    const included = new Set<string>();
    const assignments = accepted.map(brief => {
      const member = members.find(item => item.id === brief.member);
      if (!member || member.id === chief.id || included.has(member.id) ||
        !draft.briefs?.some(item => item.member === member.id)) throw new Error('Review the recipients and generate a fresh draft if the roster changed.');
      if (saveRoles && brief.rolePrompt && this.memberBusy(member.id)) throw new Error('Finish active tasks before updating a member’s saved role instructions.');
      included.add(member.id);
      return { brief, member };
    });
    this.db.atomic(() => {
      this.db.put('tasks', { ...draft, briefs: accepted, dispatched: true }, conversation);
      for (const { brief, member } of assignments) {
        if (saveRoles && brief.rolePrompt) this.db.put('members', { ...member, instructions: brief.rolePrompt }, member.project);
        const task: Task = { id: randomUUID(), conversation, member: member.id, sender: chief.id,
          parent: draft.id, trace: draft.trace, path: [chief.id, member.id], reason: 'briefed',
          text: brief.taskPrompt, rolePrompt: brief.rolePrompt,
          attachments: [], private: false, status: 'queued', deadline: Date.now() + this.timeout, attempt: 1 };
        this.db.put('tasks', task, conversation);
        this.message(task, 'dispatch', 'You', brief.taskPrompt, undefined, member.name);
      }
    });
    this.schedule();
  }

  private parseBriefs(output: string, allowedIds: string[]) {
    let value: unknown;
    try { value = JSON.parse(output.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); }
    catch { throw new Error('The assistant did not return valid briefing JSON. Retry or choose a different assistant.'); }
    const parsed = briefSchema.safeParse(value);
    if (!parsed.success) throw new Error('The assistant returned an invalid briefing. Retry or choose a different assistant.');
    const members = new Set(parsed.data.map(item => item.member));
    if (members.size !== parsed.data.length || [...members].some(id => !allowedIds.includes(id))) {
      throw new Error('The assistant proposed duplicate or out-of-project recipients.');
    }
    return parsed.data;
  }

  private memberBusy(id: string) {
    if (this.db.all('runs').some(run => run.status === 'running' && Object.values(run.members ?? {}).includes(id))) return true;
    return [...this.active.values()].some(run => run.member === id) ||
      this.db.all('tasks').some(task => task.member === id && !TERMINAL.includes(task.status));
  }

  attach(conversation: string, source: string, validateImage?: (bytes: Buffer) => boolean) {
    this.scope(conversation);
    const ext = extname(source).toLowerCase();
    if (textExtensions.has(ext)) return this.writeArtifact(conversation, basename(source), readText(source));
    if (!['.png', '.jpg', '.jpeg'].includes(ext)) throw new Error('Choose a supported text file, PNG or JPEG.');
    const bytes = readFileBounded(source, imageLimit, 'Choose an image under 5 MiB.');
    const image = ext === '.png' ? 'png' : 'jpeg';
    const valid = image === 'png'
      ? bytes.subarray(0, pngSignature.length).equals(pngSignature) && bytes.length >= 33 &&
        bytes.subarray(12, 16).toString('ascii') === 'IHDR' &&
        boundedDimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
      : jpegHasBoundedDimensions(bytes);
    if (!valid || (validateImage && !validateImage(bytes))) throw new Error('Choose a valid PNG or JPEG image.');
    return this.writeArtifact(conversation, basename(source), bytes, image);
  }

  replyForExport(conversation: string, id: string) {
    const { project } = this.scope(conversation);
    const message = this.db.get('messages', id);
    if (!message || message.conversation !== conversation || !['agent', 'result'].includes(message.kind)) {
      throw new Error('Select a completed reply in this conversation.');
    }
    return { text: message.text, root: project.root };
  }

  artifact(conversation: string, id: string) {
    const artifact = this.db.get('artifacts', id);
    if (!artifact || artifact.conversation !== conversation) throw new Error('Attachment is outside the active conversation.');
    const path = join(this.artifactRoot, artifact.id + (artifact.image ? '.' + artifact.image : ''));
    return artifact.image ? { artifact, imagePath: path } : { artifact, text: readText(path) };
  }

  imageBytes(path: string) {
    return readFileBounded(path, imageLimit, 'Choose an image under 5 MiB.');
  }

  private writeArtifact(conversation: string, name: string, content: string | Buffer, image?: Artifact['image']) {
    const id = randomUUID();
    writeFileSync(join(this.artifactRoot, id + (image ? '.' + image : '')), content, { flag: 'wx', mode: 0o600 });
    const artifact: Artifact = { id, conversation, name, bytes: Buffer.byteLength(content), image };
    return this.db.put('artifacts', artifact, conversation);
  }

  send(conversation: string, text: string, attachments: string[], isPrivate: boolean, memberId?: string) {
    this.ensureRunning();
    const { project, members, thread } = this.scope(conversation);
    const recipient = thread.directMember ?? memberId;
    if (thread.directMember && memberId && memberId !== thread.directMember) {
      throw new Error('This conversation has a fixed recipient.');
    }
    if (isPrivate && !recipient) throw new Error('Choose a recipient for a private turn.');
    const member = recipient ? members.find(item => item.id === recipient) : members.find(item => item.lead);
    if (!member) throw new Error('Select a team lead or address a member.');
    if (!text.trim() && !attachments.length) throw new Error('Enter a message or attach a file.');
    const hasImages = attachments.map(id => this.artifact(conversation, id)).some(file => file.artifact.image);
    const chatModel = thread.directMember ? { ...(thread.chatModel ?? { client: member.client, model: member.model }), override: Boolean(thread.chatModel) } : undefined;
    if (hasImages && !['codex', 'mock'].includes(chatModel?.client ?? member.client)) {
      throw new Error('Select a Codex member to send images.');
    }
    const request = text.trim() || (hasImages ? 'Describe the attached image.' : 'Read the attached file.');
    const task = this.db.atomic(() => {
      const id = randomUUID();
      const task: Task = { id, conversation, member: member.id, trace: id, path: [member.id],
        reason: 'user', text: request, attachments, private: Boolean(thread.directMember) || isPrivate, status: 'queued',
        deadline: Date.now() + this.timeout, attempt: 1, chatModel };
      this.db.put('tasks', task, conversation);
      this.message(task, 'user', 'You', text, undefined, member.name, attachments);
      if (!thread.directMember && !thread.customName && thread.name === 'New conversation') {
        this.db.put('conversations', { ...thread, name: (text || request).replace(/\s+/g, ' ').slice(0, 44) }, project.id);
      }
      return task;
    });
    this.schedule();
    return task;
  }

  stop() {
    this.paused = true;
    for (const task of this.db.all('tasks')) if (!TERMINAL.includes(task.status)) this.cancel(task.id);
    this.changed();
  }

  resume() {
    if (this.quitting) return;
    this.paused = false;
    this.schedule();
  }

  shutdown() {
    this.quitting = true;
    for (const [id, run] of this.active) {
      const task = this.db.get('tasks', id);
      if (task?.status === 'running') this.finish(task, 'interrupted', 'Studio closed during execution.');
      run.controller.abort();
    }
  }

  cancelConversation(conversation: string) {
    this.scope(conversation);
    for (const run of this.db.all('runs', conversation)) this.cancelProject(conversation, run.id);
    for (const task of this.db.all('tasks', conversation)) this.cancel(task.id, false);
  }

  cancel(id: string, followUp = true) {
    const task = this.db.get('tasks', id);
    if (task && !TERMINAL.includes(task.status)) {
      this.finish(task, 'cancelled', 'Cancelled by the user.', followUp);
      this.active.get(id)?.controller.abort();
    }
  }

  retry(id: string) {
    this.ensureRunning();
    const task = this.db.get('tasks', id);
    if (!task || task.flow || !['failed', 'cancelled', 'interrupted'].includes(task.status) || task.attempt >= 3) {
      throw new Error('This task cannot be retried.');
    }
    if (this.active.has(id)) throw new Error('Wait for the previous process to exit.');
    if (!this.scope(task.conversation).members.some(member => member.id === task.member)) throw new Error('Restore the task recipient before retrying.');
    if (this.db.all('tasks', task.conversation).some(other => other.parent === task.id && other.reason !== 'result')) {
      throw new Error('This turn already dispatched work. Review its child tasks before starting a new turn.');
    }
    this.db.put('tasks', { ...task, status: 'queued', deadline: Date.now() + this.timeout, attempt: task.attempt + 1,
      error: undefined, result: undefined, providerRef: undefined }, task.conversation);
    this.schedule();
  }

  approve(id: string, allow: boolean) {
    const approval = this.db.get('approvals', id);
    if (!approval || approval.status !== 'pending' || !this.answers.has(id)) throw new Error('Approval is no longer pending.');
    if (allow && !approval.approvable) throw new Error('This request would exceed the project policy.');
    this.resolveApproval(approval, allow ? 'allowed' : 'denied');
  }

  private ensureRunning() {
    if (this.paused || this.quitting) throw new Error('The team is stopped. Resume it before sending new work.');
  }

  private scope(conversation: string) {
    const thread = this.db.get('conversations', conversation);
    const project = thread && this.db.get('projects', thread.project);
    if (!thread || !project) throw new Error('Conversation not found.');
    return { project, thread, members: this.db.all('members', project.id) };
  }

  private message(task: Task, kind: Message['kind'], sender: string, text: string,
    member?: string, recipient?: string, attachments?: string[]) {
    this.db.put('messages', { id: randomUUID(), conversation: task.conversation, member, sender,
      recipient, kind, text: limit(text), task: task.id, attachments, private: task.private, time: Date.now(),
      chatModel: kind === 'agent' || kind === 'error' ? task.chatModel : undefined }, task.conversation);
  }

  private schedule() {
    this.changed();
    if (this.scheduled || this.quitting) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      if (this.quitting || this.paused) return;
      for (const task of this.db.all('tasks')) {
        if (this.active.size >= MAX_CONCURRENT) break;
        if (task.status !== 'queued' || [...this.active.values()].some(run => run.member === task.member)) continue;
        if (task.deadline <= Date.now()) this.finish(task, 'failed', 'The queue deadline elapsed.');
        else void this.execute(task);
      }
    });
  }

  private async execute(original: Task) {
    const { project, members, thread } = this.scope(original.conversation);
    const baseMember = original.flow ? this.projectWork.member(original) : members.find(item => item.id === original.member);
    const member = baseMember && original.chatModel ? { ...baseMember, client: original.chatModel.client, model: original.chatModel.model, effort: original.chatModel.override ? '' : baseMember.effort } : baseMember;
    if (!member) return this.finish(original, 'failed', 'The task recipient was removed.');
    const task = this.db.put('tasks', { ...original, status: 'running' }, original.conversation);
    const controller = new AbortController();
    const stream = { controller, member: member.id, conversation: task.conversation, text: '' };
    this.active.set(task.id, stream);
    const timer = setTimeout(() => {
      this.finish(task, 'failed', 'The execution deadline elapsed.');
      controller.abort();
    }, Math.max(1, task.deadline - Date.now()));
    this.changed();
    try {
      if (task.chatModel?.override) {
        const { candidates } = await this.chatModelOptions(task.conversation, [task.chatModel.client]);
        if (!candidates.some(item => item.client === task.chatModel!.client && item.model === task.chatModel!.model))
          throw new Error('This chat model is no longer available. Check your connections.');
      }
      if (controller.signal.aborted) return;
      if (realpathSync(project.root) !== project.root) throw new Error('The approved project folder changed. Create a project with its current location.');
      const handoff = resultHandoff(task);
      const history = task.flow ? [] : this.relevantHistory(task, member, thread, handoff?.kind === 'briefing' ? handoff.goal : undefined);
      const recipients = task.reason === 'briefing'
        ? members.filter(person => person.id !== member.id)
          .map(({ id, name, role, instructions, reportsTo }) => ({ id, name, role, instructions, reportsTo }))
        : undefined;
      const prompt = task.flow ? this.projectWork.prompt(task) : JSON.stringify({
        workType: task.reason, request: handoff ?? task.text, recentRelevantMessages: history,
        role: member.role, responsibilities: member.instructions === task.rolePrompt ? undefined : member.instructions,
        private: task.private,
        supervisor: members.find(person => person.id === member.reportsTo)?.name,
        directReports: members.filter(person => person.reportsTo === member.id).map(({ name, role }) => ({ name, role })),
        recipients, approvedRolePrompt: task.rolePrompt,
        outputFormat: recipients
          ? 'Produce a JSON array with up to six objects {member, rolePrompt, taskPrompt}. Use the exact roster ID for member. Draft only relevant work and never delegate. rolePrompt describes role, scope and reporting. taskPrompt describes objective, output and acceptance. Return JSON as final response or via submit_result.'
          : task.reason === 'briefed' ? 'Perform the request using the approvedRolePrompt. Submit your result.' : undefined,
      });
      const adapter = this.adapter(member.client);
      const attachments = task.attachments.map(id => this.artifact(task.conversation, id));
      if (task.flow) this.db.put('tasks', { ...task, adapterStarted: true }, task.conversation);
      const output = await adapter.run({
        member, task, project, prompt, attachments,
        signal: controller.signal,
        delta: text => {
          if (controller.signal.aborted) return;
          stream.text = limit(stream.text + text);
          this.changed();
        },
        reference: providerRef => {
          const live = this.db.get('tasks', task.id);
          if (live?.status === 'running') this.db.put('tasks', { ...live, providerRef }, task.conversation);
        },
        tool: (name, args, callId) => this.tool(task, member, name, args, callId),
        usage: usage => {
          const live = this.db.get('tasks', task.id);
          if (live?.status === 'running') this.db.put('tasks', {
            ...live, usage: { input: (live.usage?.input ?? 0) + usage.input, output: (live.usage?.output ?? 0) + usage.output,
              cachedInput: usage.cachedInput === undefined && live.usage?.cachedInput === undefined ? undefined :
                (live.usage?.cachedInput ?? 0) + (usage.cachedInput ?? 0) },
          }, task.conversation);
        },
        approval: (description, allowed) => task.flow
          ? Promise.resolve(false) : this.ask(task, member, description, allowed),
      });
      if (recipients && !controller.signal.aborted) {
        const live = this.db.get('tasks', task.id);
        if (live?.status === 'running') {
          const briefs = this.parseBriefs(live.result || output, recipients.map(item => item.id));
          this.db.put('tasks', { ...live, briefs, result: 'Drafted team briefs. Review and confirm to dispatch.' }, task.conversation);
        }
      }
      this.finish(task, 'done', output);
    } catch (error) {
      if (!controller.signal.aborted) this.finish(task, 'failed', error instanceof Error ? error.message : 'Client execution failed.');
    } finally {
      clearTimeout(timer);
      this.active.delete(task.id);
      this.approvalCalls.delete(task.id);
      this.fileEditCalls.delete(task.id);
      this.schedule();
    }
  }

  private relevantHistory(task: Task, member: Member, thread: Conversation, briefingGoal?: string) {
    const messages = this.db.all('messages', task.conversation).filter(message => {
      if (message.task === task.id || (message.private && !(task.private && thread.directMember === member.id))) return false;
      if (briefingGoal !== undefined && message.task === task.parent && message.kind === 'user' &&
        briefingGoal.startsWith(message.text.slice(0, HISTORY_TEXT_LIMIT))) return false;
      return message.member === member.id || (message.kind === 'user' && message.task &&
        this.db.get('tasks', message.task)?.member === member.id);
    });
    if (!task.parent) return messages.slice(-HISTORY_LIMIT).map(projectMessage);

    // Keep the originating work in view even when newer turns share the conversation.
    const trace = new Set(this.db.all('tasks', task.conversation).filter(item => item.trace === task.trace).map(item => item.id));
    const fromTrace = (message: Message) => message.task !== undefined && trace.has(message.task);
    const related = messages.filter(fromTrace).slice(-HISTORY_LIMIT);
    const selected = new Set(related);
    const remaining = HISTORY_LIMIT - related.length;
    if (remaining) {
      const other = messages.filter(message => !fromTrace(message));
      for (const message of other.slice(-remaining)) selected.add(message);
    }
    return messages.filter(message => selected.has(message)).map(projectMessage);
  }

  private finish(original: Task, status: ResultStatus, text: string, followUp = true) {
    const task = this.db.get('tasks', original.id);
    if (!task || TERMINAL.includes(task.status)) return;
    const member = this.db.get('members', task.member);
    const final = limit(task.result || text || 'The client completed without returning text.');
    this.db.atomic(() => {
      this.db.put('tasks', { ...task, status, result: status === 'done' ? final : undefined,
        error: status === 'done' ? undefined : limit(text) }, task.conversation);
      if (task.flow) {
        this.projectWork.complete(this.db.get('tasks', task.id)!, final);
        return;
      }
      if (status === 'done') {
        const artifacts = task.reason === 'assignment' || task.reason === 'message' || task.reason === 'briefed'
          ? [this.writeArtifact(task.conversation, 'task-result.md', final.slice(0, 16_000)).id] : undefined;
        this.message(task, artifacts ? 'result' : 'agent', member?.name ?? 'Agent', final,
          task.member, task.sender ? this.db.get('members', task.sender)?.name : undefined, artifacts);
      } else {
        this.message(task, 'error', member?.name ?? 'Studio', text, task.member);
      }
      if (task.reason === 'briefed' && followUp && !this.paused && !this.quitting) {
        this.returnBriefed(task);
      } else if (task.sender && !['cancelled', 'interrupted'].includes(status) && !this.paused && !this.quitting) {
        this.returnResult(task, status, status === 'done' ? final : text);
      }
    });
    for (const approval of this.db.all('approvals', task.conversation)) {
      if (approval.task === task.id && approval.status === 'pending') this.resolveApproval(approval, 'expired');
    }
    this.schedule();
  }

  private returnBriefed(task: Task) {
    const tasks = this.db.all('tasks', task.conversation);
    const draft = tasks.find(item => item.id === task.parent);
    if (!draft || !this.db.get('members', draft.member)) return;
    const children = tasks.filter(item => item.parent === draft.id && item.reason === 'briefed');
    const completed = children.filter((item): item is Task & { status: ResultStatus } => isTerminal(item.status));
    if (completed.length !== children.length ||
      tasks.some(item => item.parent === draft.id && item.reason === 'result')) return;
    this.db.put('tasks', {
      id: randomUUID(), conversation: task.conversation, member: draft.member, parent: draft.id,
      trace: draft.trace, path: [draft.member], reason: 'result', status: 'queued', attempt: 1,
      private: false, attachments: [], deadline: Date.now() + this.timeout,
      text: 'Summarize delivered result',
      handoff: { kind: 'briefing', goal: draft.text.slice(0, 2000), results: completed.map(child => ({
        name: this.db.get('members', child.member)?.name ?? child.member,
        status: child.status, result: (child.result ?? child.error ?? '').slice(0, 3000),
      })) },
    }, task.conversation);
  }

  private returnResult(task: Task, status: ResultStatus, text: string) {
    if (!task.sender || !this.scope(task.conversation).members.some(member => member.id === task.sender)) return;
    const tasks = this.db.all('tasks', task.conversation);
    if (tasks.filter(other => other.trace === task.trace).length >= MAX_TURNS ||
      tasks.some(other => other.parent === task.id && other.reason === 'result')) return;
    this.db.put('tasks', {
      id: randomUUID(), conversation: task.conversation, member: task.sender, parent: task.id, trace: task.trace,
      path: task.path, reason: 'result', text: 'Summarize delivered result',
      handoff: { kind: 'delegation', status, worker: task.member, result: text },
      attachments: [], status: 'queued', attempt: 1, private: task.private, deadline: task.deadline,
    }, task.conversation);
  }

  private projectPath(project: Project, supplied: string, directory: boolean) {
    const parts = directory && supplied === '.' ? [] : supplied.split(/[\\/]/);
    if (isAbsolute(supplied) || parts.some(directory ? privateDirectoryEntry : unsafeProjectPathPart)) {
      throw new Error('Use a relative path inside the approved project folder.');
    }
    const root = realpathSync(project.root);
    if (root !== project.root) throw new Error('The approved project folder changed.');
    if (!directory && !textExtensions.has(extname(supplied).toLowerCase())) {
      throw new Error('Choose a supported text file in the approved project folder.');
    }
    let path = root;
    for (const part of parts) {
      path = join(path, part);
      if (lstatSync(path).isSymbolicLink()) throw new Error('Project file access cannot follow links.');
    }
    const resolved = directory ? realpathSync.native(path) : realpathSync(path);
    const displacement = relative(directory ? realpathSync.native(root) : root, resolved);
    const resolvedParts = displacement ? displacement.split(/[\\/]/) : [];
    if (isAbsolute(displacement) || resolvedParts.some(directory ? privateDirectoryEntry : unsafeProjectPathPart)) {
      throw new Error('Use a relative path inside the approved project folder.');
    }
    if (directory && !lstatSync(resolved).isDirectory()) throw new Error('Choose a directory inside the approved project folder.');
    return resolved;
  }

  private async reviewFileEdit(task: Task, member: Member, project: Project, edit: ProjectFileEdit, key: string): Promise<FileEditReceipt> {
    if (!['.md', '.txt'].includes(extname(edit.path).toLowerCase())) {
      throw new Error('Choose an existing .md or .txt file in the approved project folder.');
    }
    const resolvePath = () => this.projectPath(project, edit.path, false);
    const path = resolvePath();
    const identity = editFileIdentity(path);
    if (!identity.isFile() || identity.nlink !== 1n) throw new Error('Choose a regular file without links.');
    const fd = openSync(path, constants.O_RDONLY | noFollow);
    let hash: string;
    try { hash = digest(readEditFile(fd, identity)); }
    finally { closeSync(fd); }

    const allowed = await this.ask(task, member, 'Replace exact text in a local project file', true, key, edit);
    const approvalId = this.approvalCalls.get(task.id)?.get(key);
    const approval = approvalId && this.db.get('approvals', approvalId);
    if (!allowed) return { path: edit.path, outcome: approval && approval.status === 'denied' ? 'denied' : 'expired' };
    const outcome = this.db.get('tasks', task.id)?.status === 'running' && Date.now() < task.deadline
      ? this.applyFileEdit(resolvePath, { path, identity, hash }, edit) : 'expired';
    if (approval && approval.fileEdit) {
      this.db.put('approvals', { ...approval, fileEdit: { ...approval.fileEdit, outcome } }, task.conversation);
      this.changed();
    }
    return { path: edit.path, outcome };
  }

  private applyFileEdit(resolvePath: () => string, original: { path: string; identity: FileIdentity; hash: string }, edit: ProjectFileEdit): ProjectFileEditOutcome {
    const { path, identity, hash } = original;
    const matchesPath = () => resolvePath() === path && sameEditFile(identity, editFileIdentity(path));
    let fd: number | undefined;
    try {
      if (!matchesPath()) return 'stale';
      fd = openSync(path, constants.O_RDWR | noFollow);
      const bytes = readEditFile(fd, identity);
      if (digest(bytes) !== hash) return 'stale';
      if (bytes.includes(0)) return 'no-match';
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
      catch { return 'no-match'; }
      const start = text.indexOf(edit.oldText);
      if (start === -1 || text.indexOf(edit.oldText, start + 1) !== -1) return 'no-match';
      const updated = Buffer.from(text.slice(0, start) + edit.newText + text.slice(start + edit.oldText.length));
      if (updated.length > MAX_BYTES) return 'too-large';
      // Write only through the verified descriptor, so swapping the path cannot redirect the edit.
      if (!matchesPath() || !sameEditFile(identity, fstatSync(fd, { bigint: true }))) return 'stale';
      try { writeEditFile(fd, updated); }
      catch {
        try { writeEditFile(fd, bytes); }
        catch { return 'verify-file'; }
        return 'write-failed';
      }
      return 'applied';
    } catch {
      return 'stale';
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  private async tool(task: Task, member: Member, name: string, args: unknown, callId: string) {
    this.ensureRunning();
    const live = this.db.get('tasks', task.id);
    if (live?.status !== 'running' || Date.now() >= live.deadline) throw new Error('This tool session expired.');
    if (!Object.hasOwn(tools, name)) throw new Error('Unknown organization tool.');
    const tool = name as ToolName;
    if (task.flow && !['report_progress', 'submit_result'].includes(tool)) {
      throw new Error('Approved project runs only expose progress and result submission.');
    }
    if (tool === 'propose_project_file_edit') {
      const { project } = this.scope(task.conversation);
      if (!canProposeProjectFileEdit({ task, project, member })) {
        throw new Error('Project file edits require a direct request in a real project.');
      }
      const edit = tools.propose_project_file_edit.schema.parse(args);
      const calls = this.fileEditCalls.get(task.id) ?? new Map();
      const existing = calls.get(callId);
      if (existing) {
        if (existing.edit.path !== edit.path || existing.edit.oldText !== edit.oldText || existing.edit.newText !== edit.newText) {
          throw new Error('This tool call already proposed a different replacement.');
        }
        return existing.receipt;
      }
      this.fileEditCalls.set(task.id, calls);
      const receipt = this.reviewFileEdit(task, member, project, edit, JSON.stringify([tool, callId]));
      calls.set(callId, { edit, receipt });
      return receipt;
    }
    const parsed = tools[tool].schema.parse(args);
    if (tool === 'list_members') {
      return this.scope(task.conversation).members.map(({ id, name, role, lead, reportsTo }) => ({ id, name, role, lead, reportsTo }));
    }
    if (task.reason === 'briefing' && !['submit_result', 'report_progress'].includes(tool)) throw new Error('Briefing turns only draft proposals.');
    if ((tool === 'read_project_file' || tool === 'list_project_directory') && 'path' in parsed) {
      const { project } = this.scope(task.conversation);
      if (project.demo || task.reason !== 'user') throw new Error('Project file access requires a direct request in a real project.');
      const directory = tool === 'list_project_directory';
      this.projectPath(project, parsed.path, directory);
      const description = directory
        ? 'List names in local project directory: ' + (parsed.path === '.' ? '. (project root)' : parsed.path)
        : 'Read local project file: ' + parsed.path;
      const allowed = await this.ask(task, member, description, true, JSON.stringify([tool, callId, parsed.path]));
      if (!allowed || this.db.get('tasks', task.id)?.status !== 'running' || Date.now() >= live.deadline) {
        throw new Error('Project file access was not approved.');
      }
      const path = this.projectPath(project, parsed.path, directory);
      return directory ? { path: parsed.path, ...listDirectory(path) } : { path: parsed.path, text: readText(path) };
    }
    if (tool === 'request_approval' && 'text' in parsed) {
      return { approved: await this.ask(task, member, parsed.text, true, JSON.stringify([tool, callId])) };
    }
    const result = this.db.once(task.id, `${task.attempt}:${callId}`, () => {
      if (!('text' in parsed) || typeof parsed.text !== 'string') throw new Error('Text is required.');
      if (tool === 'report_progress') {
        this.message(task, 'progress', member.name, parsed.text, member.id);
        return { accepted: true };
      }
      if (tool === 'submit_result') {
        if (live.result) throw new Error('A result has already been submitted.');
        this.db.put('tasks', { ...live, result: parsed.text }, task.conversation);
        return { accepted: true };
      }
      if (task.private) throw new Error('Private turns cannot forward information to another member.');
      if (['result', 'briefed'].includes(task.reason) || (tool === 'assign_task' && !member.canDelegate)) throw new Error('This turn cannot delegate that action.');
      if (!('member' in parsed) || typeof parsed.member !== 'string') throw new Error('A recipient is required.');
      const target = this.scope(task.conversation).members.find(item => item.id === parsed.member);
      if (!target) throw new Error('The recipient is outside this project.');
      if (task.path.includes(target.id) || task.path.length >= MAX_DEPTH) throw new Error('Delegation cycle or depth limit.');
      const tasks = this.db.all('tasks', task.conversation).filter(item => item.trace === task.trace);
      if (tasks.length + tasks.filter(item => item.sender && !TERMINAL.includes(item.status)).length + 2 > MAX_TURNS) {
        throw new Error('This trace has reached its turn limit.');
      }
      if (tasks.some(item => item.parent === task.id && item.member === target.id && item.text === parsed.text)) {
        throw new Error('This work is already queued for that recipient.');
      }
      const child: Task = { id: randomUUID(), conversation: task.conversation, member: target.id,
        sender: member.id, parent: task.id, trace: task.trace, path: [...task.path, target.id],
        reason: tool === 'send_message' ? 'message' : 'assignment', text: parsed.text, attachments: [],
        private: false, status: 'queued', deadline: task.deadline, attempt: 1 };
      this.db.put('tasks', child, task.conversation);
      this.message(child, 'dispatch', member.name, child.text, member.id, target.name);
      return { accepted: true, taskId: child.id };
    });
    this.schedule();
    return result;
  }

  private ask(task: Task, member: Member, description: string, approvable: boolean, callId?: string, fileEdit?: Approval['fileEdit']) {
    if (this.db.get('tasks', task.id)?.status !== 'running') return Promise.resolve(false);
    const calls = this.approvalCalls.get(task.id) ?? new Map<string, string>();
    const id = (callId && calls.get(callId)) || randomUUID();
    if (callId) {
      calls.set(callId, id);
      this.approvalCalls.set(task.id, calls);
    }
    const previous = this.db.get('approvals', id);
    if (previous) return Promise.resolve(previous.status === 'allowed');
    this.db.put('approvals', { id, conversation: task.conversation, task: task.id,
      member: member.id, client: member.client, description: limit(description), status: 'pending', approvable, fileEdit }, task.conversation);
    return new Promise<boolean>(resolve => {
      this.answers.set(id, resolve);
      this.changed();
    });
  }

  private resolveApproval(approval: Approval, status: Approval['status']) {
    this.db.put('approvals', { ...approval, status }, approval.conversation);
    this.answers.get(approval.id)?.(status === 'allowed');
    this.answers.delete(approval.id);
    this.changed();
  }
}
