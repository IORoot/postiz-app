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
  // Stable id: 'database', 'redis', 'temporal', 'orchestrator' or
  // 'worker:<task queue>' for the worker of a connected platform, and
  // 'posts:last', 'posts:next', 'posts:overdue' or 'posts:failed'
  key: string;
  // unknown when the state could not be determined
  state: 'ok' | 'problem' | 'unknown';
  // Shown to the user: never put raw errors, hostnames or addresses in it
  reason: string;
  lastAt?: string;
  nextAt?: string;
  // Only on the posts rows, and only from the caller's workspace
  posts?: SystemStatusPost[];
}
