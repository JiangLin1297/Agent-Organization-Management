import type { Artifact, Discovery, Member, Project, Task } from '../shared/domain.js';

import type { TokenUsage } from '../shared/project-run.js';

export interface Run {
  member: Member;
  task: Task;
  project: Project;
  prompt: string;
  attachments: { artifact: Artifact; text?: string; imagePath?: string }[];
  signal: AbortSignal;
  delta(text: string): void;
  reference(id: string): void;
  usage?(usage: TokenUsage): void;
  tool(name: string, args: unknown, callId: string): Promise<unknown>;
  approval(description: string, approvable: boolean): Promise<boolean>;
}
export interface Adapter {
  discover(): Promise<Discovery>;
  test?(): Promise<void>;
  run(run: Run): Promise<string>;
}
