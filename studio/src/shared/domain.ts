import { z } from 'zod';

import { orgTemplate, plannerClient, projectGoal, projectPlan, runBudget, candidateSelection, deliveryDecision, type FlowWork, type ProjectRun, type TokenUsage } from './project-run.js';
import { localEndpoint, providers, realClients } from './connections.js';
import { memberNameLimit, studioLocales } from './language.js';
import { hrSources, type HrSource } from './hr-catalog.js';

const studioLocale = z.enum(studioLocales);
export const client = z.enum([...realClients, 'mock']);
export const provider = z.enum(providers);
export const modelId = z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/);
export const id = z.uuid();
const title = z.string().trim().min(1).max(100);
const body = z.string().trim().min(1).max(16_000);
export const briefEntry = z.object({
  member: id, rolePrompt: z.string().trim().max(4000), taskPrompt: z.string().trim().min(1).max(4000),
}).strict();
export const briefs = z.array(briefEntry).min(1).max(6);
export type BriefEntry = z.infer<typeof briefEntry>;
export const memberInput = z.object({
  id: id.optional(), project: id, name: z.string().trim().max(memberNameLimit), role: z.string().trim().min(1).max(120),
  autoNameLocale: studioLocale.optional(),
  reportsTo: id.nullable().optional(),
  instructions: z.string().max(4_000), client, model: z.string().max(200),
  effort: z.string().max(32), canDelegate: z.boolean(), lead: z.boolean(),
}).strict();
export const command = z.discriminatedUnion('op', [
  z.object({ op: z.literal('project-evidence'), project: id }),
  z.object({ op: z.literal('snapshot'), conversation: id.optional() }),
  z.object({ op: z.literal('storage-info') }),
  z.object({ op: z.literal('open-storage') }),
  z.object({ op: z.literal('hr-ranking') }),
  z.object({ op: z.literal('hr-source'), source: z.enum(Object.keys(hrSources) as HrSource[]) }),
  z.object({ op: z.literal('organization'), name: title }),
  z.object({ op: z.literal('project'), organization: id, name: title, demo: z.boolean(), emptyRoster: z.boolean().optional(), locale: studioLocale.optional() }),
  z.object({ op: z.literal('conversation'), project: id, name: title }),
  z.object({ op: z.literal('update-project'), project: id, changes: z.object({
    name: title.optional(), section: title.nullable().optional(),
    pinned: z.boolean().optional(), archived: z.boolean().optional(),
  }).strict() }),
  z.object({ op: z.literal('update-conversation'), conversation: id, changes: z.object({
    name: title.optional(), pinned: z.boolean().optional(), archived: z.boolean().optional(),
  }).strict() }),
  z.object({ op: z.literal('member-conversation'), project: id, member: id }),
  z.object({ op: z.literal('chat-model-options'), conversation: id }),
  z.object({ op: z.literal('chat-model'), conversation: id, selection: z.object({ client, model: z.string().max(200) }).strict().nullable() }),
  z.object({ op: z.literal('member'), data: memberInput, onlyIfEmpty: z.boolean().optional() }),
  z.object({ op: z.literal('remove'), id }),
  z.object({ op: z.literal('discover'), client }),
  z.object({ op: z.literal('codex-connect') }),
  z.object({ op: z.literal('codex-connect-status') }),
  z.object({ op: z.literal('codex-cancel-connect') }),
  z.object({ op: z.literal('save-provider'), provider, key: z.string().trim().max(1024).regex(/^[!-~]*$/), model: modelId, additionalModels: z.array(modelId).max(12).optional(), endpoint: z.string().max(500).optional() }).refine(value => value.provider === 'a2a' ? Boolean(value.endpoint && localEndpoint(value.endpoint)) : Boolean(value.key) && value.endpoint === undefined, 'Invalid provider connection'),
  z.object({ op: z.literal('forget-provider'), provider }),
  z.object({ op: z.literal('test-connection'), client }),
  z.object({ op: z.literal('chief'), project: id, member: id.nullable() }),
  z.object({ op: z.literal('draft-briefs'), conversation: id, goal: body }),
  z.object({ op: z.literal('dispatch-briefs'), conversation: id, task: id, briefs, saveRoles: z.boolean() }),
  z.object({ op: z.literal('attachment'), conversation: id }),
  z.object({ op: z.literal('save-reply'), conversation: id, message: id }),
  z.object({ op: z.literal('artifact'), conversation: id, id }),
  z.object({ op: z.literal('image-preview'), conversation: id, id }),
  z.object({ op: z.literal('transcription-ready') }),
  z.object({ op: z.literal('transcribe'), wav: z.instanceof(Uint8Array).refine(bytes => bytes.length <= 2_000_000) }),
  z.object({ op: z.literal('send'), conversation: id, member: id.optional(),
    private: z.boolean(), text: z.string().trim().max(16_000), attachments: z.array(id).max(4) }),
  z.object({ op: z.literal('project-options'), conversation: id }),
  z.object({ op: z.literal('template-project'), conversation: id, goal: projectGoal, template: orgTemplate, locale: studioLocale.optional(), candidates: z.array(candidateSelection).min(1).max(1000).optional() }),
  z.object({ op: z.literal('plan-project'), conversation: id, goal: projectGoal, client: plannerClient, model: z.string().max(200), locale: studioLocale.optional(), candidates: z.array(candidateSelection).min(1).max(1000).optional() }),
  z.object({ op: z.literal('repeat-project'), conversation: id, run: id }),
  z.object({ op: z.literal('approve-project'), conversation: id, run: id, plan: projectPlan, budget: runBudget, localHandoff: z.boolean().optional(), staffing: z.record(z.string(), id).optional(), goal: projectGoal.optional(), parallel: z.boolean().optional() }),
  z.object({ op: z.literal('retry-project-stage'), conversation: id, run: id, task: id }),
  z.object({ op: z.literal('cancel-project'), conversation: id, run: id }),
  z.object({ op: z.literal('record-delivery-decision'), conversation: id, run: id, data: deliveryDecision }),
  z.object({ op: z.literal('copy'), text: z.string().max(32_000) }),
  z.object({ op: z.literal('stop') }),
  z.object({ op: z.literal('resume') }),
  z.object({ op: z.literal('cancel'), id }),
  z.object({ op: z.literal('cancel-conversation'), conversation: id }),
  z.object({ op: z.literal('retry'), id }),
  z.object({ op: z.literal('approve'), id, allow: z.boolean() }),
]);
export type Command = z.infer<typeof command>;
export type Client = z.infer<typeof client>;
export type MemberInput = z.infer<typeof memberInput>;
export type Member = MemberInput & { id: string };
export interface Organization { id: string; name: string }
export interface Project { id: string; organization: string; name: string; root: string; demo: boolean; chief?: string; section?: string | null; pinned?: boolean; archived?: boolean }
export interface Conversation { id: string; project: string; name: string; directMember?: string; chatModel?: { client: Client; model: string }; customName?: boolean; pinned?: boolean; archived?: boolean }
export interface Artifact { id: string; conversation: string; name: string; bytes: number; image?: 'png' | 'jpeg' }
export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';
export type ResultStatus = Exclude<TaskStatus, 'queued' | 'running'>;
export type ResultHandoff =
  | { kind: 'delegation'; status: ResultStatus; worker: string; result: string }
  | { kind: 'briefing'; goal: string; results: { name: string; status: ResultStatus; result: string }[] };
export interface Task {
  id: string; conversation: string; member: string; sender?: string; parent?: string;
  trace: string; path: string[]; reason: 'user' | 'message' | 'assignment' | 'result' | 'briefing' | 'briefed' | 'project';
  text: string; attachments: string[]; private: boolean; status: TaskStatus;
  deadline: number; attempt: number; result?: string; error?: string; providerRef?: string; flow?: FlowWork; usage?: TokenUsage; rolePrompt?: string; briefs?: BriefEntry[]; dispatched?: boolean;
  handoff?: ResultHandoff; chatModel?: { client: Client; model: string; override: boolean }; adapterStarted?: boolean;
}
export type EvidenceTask = Pick<Task, 'id' | 'conversation' | 'flow' | 'status' | 'result' | 'usage' | 'adapterStarted' | 'providerRef'>;
export interface Message {
  id: string; conversation: string; member?: string; sender: string; recipient?: string;
  kind: 'user' | 'agent' | 'dispatch' | 'progress' | 'error' | 'result';
  text: string; chatModel?: { client: Client; model: string }; task?: string; attachments?: string[]; private?: boolean; time: number;
}
export interface Approval {
  id: string; conversation: string; task: string; member: string; client: Client;
  description: string; status: 'pending' | 'allowed' | 'denied' | 'expired';
  approvable: boolean;
  fileEdit?: { path: string; oldText: string; newText: string; outcome?: ProjectFileEditOutcome };
}
export type ProjectFileEditOutcome = 'applied' | 'stale' | 'no-match' | 'too-large' | 'write-failed' | 'verify-file' | 'expired';
export interface Model { id: string; name: string; efforts: string[] }
export interface Discovery { ready: boolean; detail: string; models: Model[] }
export interface Snapshot {
  organizations: Organization[]; projects: Project[]; conversations: Conversation[];
  members: Member[]; tasks: Task[]; messages: Message[];
  projectRuns: ProjectRun[]; approvals: Approval[]; artifacts: Artifact[]; stopped: boolean; activity: string[];
  streams: { task: string; conversation: string; member: string; text: string }[];
}
export interface ConnectionState { state: 'idle' | 'waiting' | 'connected' | 'failed'; detail: string }
export type Result = import('./hr-catalog.js').SweRanking | { candidates: import('./project-run.js').Candidate[] } | { evidenceTasks: EvidenceTask[] } | ConnectionState | Snapshot | Discovery | Organization | Project | Conversation | Member | Artifact | { dataUrl: string } | { transcript: string } | { storagePath: string } | null;
export interface DesktopApi {
  run(command: Command): Promise<{ ok: true; value: Result } | { ok: false; error: string }>;
  subscribe(listener: () => void): () => void;
}
