import type { State } from '@prisma/client';

export interface ErrorLogFilters {
  page: number;
  integrationId?: string;
  platform?: string;
  from?: string;
  to?: string;
}

// Query string for GET /error-log. Empty filters are left out so the server
// applies its own defaults (the last 30 days, page size 20).
export const buildErrorLogQuery = (filters: ErrorLogFilters) => {
  const params = new URLSearchParams({ page: String(filters.page) });
  if (filters.integrationId) {
    params.set('integrationId', filters.integrationId);
  }
  if (filters.platform) {
    params.set('platform', filters.platform);
  }
  if (filters.from) {
    params.set('from', `${filters.from}T00:00:00.000Z`);
  }
  if (filters.to) {
    params.set('to', `${filters.to}T23:59:59.999Z`);
  }
  return params.toString();
};

export interface ContainerLogFilters {
  source: string;
  errorsOnly: boolean;
  search: string;
}

// Query string for GET /error-log/containers/log
export const buildContainerLogQuery = (filters: ContainerLogFilters) => {
  const params = new URLSearchParams({ source: filters.source });
  if (filters.errorsOnly) {
    params.set('errorsOnly', 'true');
  }
  if (filters.search) {
    params.set('search', filters.search);
  }
  return params.toString();
};

// The post's current state, shown beside its error. A post that was later
// published is reported as resolved.
export const errorLogPostStatus = (post: {
  state: State;
  deletedAt: string | null;
}) => {
  if (post.deletedAt) {
    return { label: 'Deleted', resolved: false };
  }
  if (post.state === 'PUBLISHED') {
    return { label: 'Resolved – now published', resolved: true };
  }
  const labels: Record<string, string> = {
    ERROR: 'Error',
    QUEUE: 'Queued',
    DRAFT: 'Draft',
  };
  return { label: labels[post.state] || post.state, resolved: false };
};

// The raw body is shown pretty-printed when it is JSON, as stored otherwise.
export const formatErrorLogBody = (body: string) => {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
};
