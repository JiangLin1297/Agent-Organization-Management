import { z } from 'zod';

export const client = z.enum(['codex', 'claude', 'mock']);
export const id = z.uuid();
const title = z.string().trim().min(1).max(100);
const body = z.string().trim().min(1).max(16_000);
export const memberInput = z.object({
  id: id.optional(), project: id, name: title, role: title,
  instructions: z.string().max(4_000), client, model: z.string().max(200),
  effort: z.string().max(32), canDelegate: z.boolean(), lead: z.boolean(),
}).strict();
export const command = z.discriminatedUnion('op', [
  z.object({ op: z.literal('snapshot'), conversation: id.optional() }),
  z.object({ op: z.literal('organization'), name: title }),
  z.object({ op: z.literal('project'), organization: id, name: title, demo: z.boolean() }),
  z.object({ op: z.literal('conversation'), project: id, name: title }),
  z.object({ op: z.literal('member'), data: memberInput }),
  z.object({ op: z.literal('remove'), id }),
  z.object({ op: z.literal('discover'), client }),
  z.object({ op: z.literal('attachment'), conversation: id }),
  z.object({ op: z.literal('artifact'), conversation: id, id }),
  z.object({ op: z.literal('send'), conversation: id, member: id.optional(),
    private: z.boolean(), text: body, attachments: z.array(id).max(4) }),
  z.object({ op: z.literal('copy'), text: z.string().max(32_000) }),
  z.object({ op: z.literal('stop') }),
  z.object({ op: z.literal('resume') }),
  z.object({ op: z.literal('cancel'), id }),
  z.object({ op: z.literal('retry'), id }),
  z.object({ op: z.literal('approve'), id, allow: z.boolean() }),
]);
export type Command = z.infer<typeof command>;
export type Client = z.infer<typeof client>;
export type MemberInput = z.infer<typeof memberInput>;
export type Member = MemberInput & { id: string };
export interface Organization { id: string; name: string }
export interface Project { id: string; organization: string; name: string; root: string; demo: boolean }
export interface Conversation { id: string; project: string; name: string }
export interface Artifact { id: string; conversation: string; name: string; bytes: number }
export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';
export interface Task {
  id: string; conversation: string; member: string; sender?: string; parent?: string;
  trace: string; path: string[]; reason: 'user' | 'message' | 'assignment' | 'result';
  text: string; attachments: string[]; private: boolean; status: TaskStatus;
  deadline: number; attempt: number; result?: string; error?: string; providerRef?: string;
}
export interface Message {
  id: string; conversation: string; member?: string; sender: string; recipient?: string;
  kind: 'user' | 'agent' | 'dispatch' | 'progress' | 'error' | 'result';
  text: string; task?: string; attachments?: string[]; private?: boolean; time: number;
}
export interface Approval {
  id: string; conversation: string; task: string; member: string; client: Client;
  description: string; status: 'pending' | 'allowed' | 'denied' | 'expired';
  approvable: boolean;
}
export interface Model { id: string; name: string; efforts: string[] }
export interface Discovery { ready: boolean; detail: string; models: Model[] }
export interface Snapshot {
  organizations: Organization[]; projects: Project[]; conversations: Conversation[];
  members: Member[]; tasks: Task[]; messages: Message[];
  approvals: Approval[]; artifacts: Artifact[]; stopped: boolean; activity: string[];
  streams: { task: string; conversation: string; member: string; text: string }[];
}
export type Result = Snapshot | Discovery | Organization | Project | Conversation | Member | Artifact | null;
export interface DesktopApi {
  run(command: Command): Promise<{ ok: true; value: Result } | { ok: false; error: string }>;
  subscribe(listener: () => void): () => void;
}
