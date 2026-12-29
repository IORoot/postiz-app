import { IsEnum } from 'class-validator';

export enum SystemLoop {
  PIPELINE_SCHEDULER = 'pipeline-scheduler',
  MISSED_POSTS = 'missed-posts',
}

export class RestartLoopDto {
  @IsEnum(SystemLoop)
  loop: SystemLoop;
}

export interface SystemStatusPost {
  id: string;
  // HTML, as stored
  content: string;
  publishDate: string;
  channel: string;
  platform: string;
  // Shown to the user, same rule as the reason of a row
  reason?: string;
}

export interface SystemStatusRow {
  // Stable id: 'database', 'redis', 'temporal', 'orchestrator',
  // 'worker:<task queue>' for the worker of a connected platform, a
  // SystemLoop, or 'posts:last', 'posts:next', 'posts:overdue' or 'posts:failed'
  key: string;
  // unknown when the state could not be determined, off when turned off by
  // configuration
  state: 'ok' | 'problem' | 'unknown' | 'off';
  // Shown to the user: never put raw errors, hostnames or addresses in it
  reason: string;
  lastAt?: string;
  nextAt?: string;
  // Only on the posts rows, and only from the caller's workspace
  posts?: SystemStatusPost[];
}
