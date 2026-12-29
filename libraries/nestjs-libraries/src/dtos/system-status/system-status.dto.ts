export interface SystemStatusRow {
  // Stable id: 'database', 'redis', 'temporal', 'orchestrator' or
  // 'worker:<task queue>' for the worker of a connected platform
  key: string;
  // unknown when the state could not be determined
  state: 'ok' | 'problem' | 'unknown';
  // Shown to the user: never put raw errors, hostnames or addresses in it
  reason: string;
  lastAt?: string;
  nextAt?: string;
}
