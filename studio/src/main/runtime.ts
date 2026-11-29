import { randomUUID } from 'node:crypto';
import { openSync, closeSync, fstatSync, lstatSync, readSync, constants, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { briefs as briefSchema, type BriefEntry } from '../shared/domain.js';
import { realClients } from '../shared/connections.js';
import type { Candidate, ProjectPlan } from '../shared/project-run.js';
import { ProjectWork } from './project-run.js';
import type { Adapter } from './adapter.js';
import { tools, type ToolName } from './tools.js';
import { Store } from './store.js';
import type {
  Approval, Artifact, Client, Conversation, Discovery, Member, MemberInput, Message, Project, Snapshot, Task,
} from '../shared/domain.js';

const MAX_DEPTH = 4;
const MAX_TURNS = 12;
const MAX_CONCURRENT = 3;
const MAX_BYTES = 64 * 1024;
const TERMINAL = ['done', 'failed', 'cancelled', 'interrupted'];
const textExtensions = new Set(['.md', '.txt', '.csv', '.json', '.ts', '.js', '.py', '.log', '.yaml', '.yml']);
const limit = (text: string) => text.slice(0, 32_000);

function readText(path: string) {
  const entry = lstatSync(path);
  if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('Choose a regular text file.');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino || stat.size > MAX_BYTES) throw new Error('Choose a text file under 64 KiB.');
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > MAX_BYTES || buffer.subarray(0, length).includes(0)) throw new Error('Choose a UTF-8 text file under 64 KiB.');
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
  } finally { closeSync(fd); }
}

export class Runtime {
  private paused = false;
  private scheduled = false;
  private quitting = false;
  private active = new Map<string, { controller: AbortController; member: string; conversation: string; text: string }>();
  private approvalCalls = new Map<string, Map<string, string>>();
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
      deliver: (task, summary, outputs) => {
        const artifactIds = outputs.map((entry, index) => this.writeArtifact(
          task.conversation, `deliverable-${index + 1}.md`, '# ' + entry.title + '\n\n' + entry.text.slice(0, 16_000),
        ).id);
        this.message(task, 'result', this.projectWork.member(task)?.name ?? 'Project manager', summary,
          task.member, undefined, artifactIds);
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
    return { ...catalog, detail: 'Live test message succeeded. Tool use can be verified by running a team task.' };
  }

  invalidate(client: Client) { this.catalogs.delete(client); }

  private adapter(client: Client) {
    const adapter = this.adapters[client];
    if (!adapter) throw new Error('The selected provider is unavailable.');
    return adapter;
  }

  async projectOptions(conversation: string, requestedClients?: Client[]): Promise<{ candidates: Candidate[] }> {
    const { project } = this.scope(conversation);
    const options: Client[] = project.demo ? ['mock'] : requestedClients ?? [...realClients];
    const results = await Promise.allSettled(options.map(async client => ({
      client, catalog: await this.discover(client),
    })));
    const candidates: Candidate[] = [];
    for (const result of results) {
      if (result.status !== 'fulfilled' || !result.value.catalog.ready) continue;
      const { client, catalog } = result.value;
      const models = catalog.models.slice(0, 8);
      const entries = client === 'mock' ? [{ id: '', name: 'Simulation' }] : client === 'codex' || !models.length
        ? [{ id: '', name: 'Client default' }, ...models] : models;
      for (const model of entries) candidates.push({
        key: 'model-' + candidates.length, client, model: model.id, label: model.name,
      });
    }
    return { candidates };
  }

  async planProject(conversation: string, goal: string, client: Client, model: string) {
    this.ensureRunning();
    const { project } = this.scope(conversation);
    const { candidates } = await this.projectOptions(conversation);
    this.ensureRunning();
    const planner = candidates.find(item => item.client === client && item.model === model);
    if (!planner) throw new Error('The selected project planner is unavailable. Check its connection.');
    this.projectWork.start(conversation, project.id, goal, planner, candidates);
    this.schedule();
  }

  async approveProject(conversation: string, run: string, plan: ProjectPlan, budget: number) {
    this.ensureRunning();
    const current = this.db.get('runs', run);
    if (!current || current.conversation !== conversation || current.status !== 'approval') {
      throw new Error('This plan is outside the conversation or no longer awaits approval.');
    }
    const keys = new Set(plan.members.map(member => member.candidate));
    const clients = [...new Set(current.candidates.filter(item => keys.has(item.key)).map(item => item.client))];
    const { candidates } = await this.projectOptions(conversation, clients);
    this.ensureRunning();
    this.projectWork.approval(conversation, run, plan, budget, candidates);
    this.schedule();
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

  project(organization: string, name: string, root: string, demo: boolean, emptyRoster = false): Project {
    if (!this.db.get('organizations', organization)) throw new Error('Organization not found.');
    const rootPath = realpathSync(root);
    const project = this.db.atomic(() => {
      const project = this.db.put('projects', { id: randomUUID(), organization, name, root: rootPath, demo }, organization);
      this.db.put('conversations', { id: randomUUID(), project: project.id, name: 'New conversation' }, project.id);
      if (demo && !emptyRoster) {
        const chief = randomUUID();
        const common = { project: project.id, instructions: '', client: 'mock', model: '', effort: '' } as const;
        this.db.put('members', { ...common, id: chief, name: 'Mira', role: 'Team lead', canDelegate: true, lead: true }, project.id);
        this.db.put('members', { ...common, id: randomUUID(), name: 'Rowan', role: 'Research partner', canDelegate: false, lead: false }, project.id);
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

  saveMember(input: MemberInput) {
    const project = this.db.get('projects', input.project);
    if (!project || project.demo !== (input.client === 'mock')) throw new Error('Client is incompatible with this project mode.');
    const previous = input.id && this.db.get('members', input.id);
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
      if (input.lead) {
        for (const other of this.db.all('members', project.id)) {
          if (other.lead && other.id !== input.id) this.db.put('members', { ...other, lead: false }, project.id);
        }
      }
      return this.db.put('members', { ...input, id: input.id ?? randomUUID() }, project.id);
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
      this.db.removeMember(id);
    });
    this.changed();
  }

  draftBriefs(conversation: string, goal: string) {
    this.ensureRunning();
    const { project, members } = this.scope(conversation);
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

  attach(conversation: string, source: string) {
    this.scope(conversation);
    if (!textExtensions.has(extname(source).toLowerCase())) throw new Error('This file type is unsupported. Choose a text or code file.');
    const text = readText(source);
    return this.writeArtifact(conversation, basename(source), text);
  }

  artifact(conversation: string, id: string) {
    const artifact = this.db.get('artifacts', id);
    if (!artifact || artifact.conversation !== conversation) throw new Error('Attachment is outside the active conversation.');
    return { artifact, text: readText(join(this.artifactRoot, artifact.id)) };
  }

  private writeArtifact(conversation: string, name: string, text: string) {
    const id = randomUUID();
    writeFileSync(join(this.artifactRoot, id), text, { flag: 'wx', mode: 0o600 });
    const artifact: Artifact = { id, conversation, name, bytes: Buffer.byteLength(text) };
    return this.db.put('artifacts', artifact, conversation);
  }

  send(conversation: string, text: string, attachments: string[], isPrivate: boolean, memberId?: string) {
    this.ensureRunning();
    const { project, members } = this.scope(conversation);
    if (isPrivate && !memberId) throw new Error('Choose a recipient for a private turn.');
    const member = memberId ? members.find(item => item.id === memberId) : members.find(item => item.lead);
    if (!member) throw new Error('Select a team lead or address a member.');
    attachments.forEach(id => this.artifact(conversation, id));
    const task = this.db.atomic(() => {
      const id = randomUUID();
      const task: Task = { id, conversation, member: member.id, trace: id, path: [member.id],
        reason: 'user', text, attachments, private: isPrivate, status: 'queued',
        deadline: Date.now() + this.timeout, attempt: 1 };
      this.db.put('tasks', task, conversation);
      this.message(task, 'user', 'You', text, undefined, member.name, attachments);
      const thread = this.db.get('conversations', conversation);
      if (thread?.name === 'New conversation') {
        this.db.put('conversations', { ...thread, name: text.replace(/\s+/g, ' ').slice(0, 44) }, project.id);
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

  cancel(id: string) {
    const task = this.db.get('tasks', id);
    if (task && !TERMINAL.includes(task.status)) {
      this.finish(task, 'cancelled', 'Cancelled by the user.');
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
    if (!project) throw new Error('Conversation not found.');
    return { project, members: this.db.all('members', project.id) };
  }

  private message(task: Task, kind: Message['kind'], sender: string, text: string,
    member?: string, recipient?: string, attachments?: string[]) {
    this.db.put('messages', { id: randomUUID(), conversation: task.conversation, member, sender,
      recipient, kind, text: limit(text), task: task.id, attachments, private: task.private, time: Date.now() }, task.conversation);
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
    const { project, members } = this.scope(original.conversation);
    const member = original.flow ? this.projectWork.member(original) : members.find(item => item.id === original.member);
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
      if (realpathSync(project.root) !== project.root) throw new Error('The approved project folder changed. Create a project with its current location.');
      const history = task.flow ? [] : this.db.all('messages', task.conversation).filter(message =>
        message.task !== task.id && !message.private &&
        (message.member === member.id || (message.kind === 'user' && message.task && this.db.get('tasks', message.task)?.member === member.id)))
        .slice(-6).map(message => ({ sender: message.sender, text: message.text.slice(0, 1_200) }));
      const recipients = task.reason === 'briefing'
        ? members.filter(person => person.id !== member.id).map(({ id, name, role, instructions }) => ({ id, name, role, instructions }))
        : undefined;
      const prompt = task.flow ? this.projectWork.prompt(task) : JSON.stringify({
        workType: task.reason, request: task.text, recentRelevantMessages: history,
        role: member.role, responsibilities: member.instructions, private: task.private,
        recipients, approvedRolePrompt: task.rolePrompt,
        outputFormat: recipients
          ? 'Produce a JSON array with up to six objects {member, rolePrompt, taskPrompt}. Use the exact roster ID for member. Draft only relevant work and never delegate. rolePrompt describes role, scope and reporting. taskPrompt describes objective, output and acceptance. Return JSON as final response or via submit_result.'
          : task.reason === 'briefed' ? 'Perform the request using the approvedRolePrompt. Submit your result.' : undefined,
      });
      const output = await this.adapter(member.client).run({
        member, task, project, prompt,
        attachments: task.attachments.map(id => this.artifact(task.conversation, id)),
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
            ...live, usage: { input: (live.usage?.input ?? 0) + usage.input, output: (live.usage?.output ?? 0) + usage.output },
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
      this.schedule();
    }
  }

  private finish(original: Task, status: Task['status'], text: string) {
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
      if (task.reason === 'briefed' && !this.paused && !this.quitting) {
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
    if (children.some(item => !TERMINAL.includes(item.status)) ||
      tasks.some(item => item.parent === draft.id && item.reason === 'result')) return;
    this.db.put('tasks', {
      id: randomUUID(), conversation: task.conversation, member: draft.member, parent: draft.id,
      trace: draft.trace, path: [draft.member], reason: 'result', status: 'queued', attempt: 1,
      private: false, attachments: [], deadline: Date.now() + this.timeout,
      text: JSON.stringify({ goal: draft.text.slice(0, 2000), results: children.map(child => ({
        name: this.db.get('members', child.member)?.name ?? child.member,
        status: child.status, result: (child.result ?? child.error ?? '').slice(0, 3000),
      })) }),
    }, task.conversation);
  }

  private returnResult(task: Task, status: Task['status'], text: string) {
    if (!task.sender || !this.scope(task.conversation).members.some(member => member.id === task.sender)) return;
    const tasks = this.db.all('tasks', task.conversation);
    if (tasks.filter(other => other.trace === task.trace).length >= MAX_TURNS ||
      tasks.some(other => other.parent === task.id && other.reason === 'result')) return;
    this.db.put('tasks', { ...task, id: randomUUID(), member: task.sender, sender: undefined, parent: task.id,
      reason: 'result', text: JSON.stringify({ status, worker: task.member, result: text }),
      attachments: [], status: 'queued', attempt: 1, result: undefined, providerRef: undefined, error: undefined }, task.conversation);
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
    const parsed = tools[tool].schema.parse(args);
    if (tool === 'list_members') {
      return this.scope(task.conversation).members.map(({ id, name, role, lead }) => ({ id, name, role, lead }));
    }
    if (task.reason === 'briefing' && !['submit_result', 'report_progress'].includes(tool)) throw new Error('Briefing turns only draft proposals.');
    if (tool === 'request_approval' && 'text' in parsed) {
      return { approved: await this.ask(task, member, parsed.text, true, callId) };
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

  private ask(task: Task, member: Member, description: string, approvable: boolean, callId?: string) {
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
      member: member.id, client: member.client, description: limit(description), status: 'pending', approvable }, task.conversation);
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
