'use client';

import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import {
  buildErrorLogQuery,
  ErrorLogFilters,
} from '@gitroom/frontend/components/error-log/error-log.utils';

export interface ErrorLogItem {
  id: string;
  message: string;
  body: string;
  platform: string;
  createdAt: string;
  post: {
    id: string;
    state: 'QUEUE' | 'PUBLISHED' | 'ERROR' | 'DRAFT';
    publishDate: string;
    deletedAt: string | null;
    integration: {
      id: string;
      name: string;
      customName: string | null;
      picture: string | null;
      providerIdentifier: string;
    } | null;
  };
}

export interface ErrorLogResponse {
  items: ErrorLogItem[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
}

// Only fetches for workspace ADMINs (enabled), so other roles never call the endpoint.
export const useErrorLog = (filters: ErrorLogFilters, enabled: boolean) => {
  const fetch = useFetch();
  const key = enabled ? `/error-log?${buildErrorLogQuery(filters)}` : null;
  return useSWR<ErrorLogResponse>(key, async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error('Failed to load error log');
    }
    return res.json();
  });
};

// Platforms present in this workspace's error rows, so filters cover errors
// from channels that are no longer connected.
export const useErrorLogPlatforms = (enabled: boolean) => {
  const fetch = useFetch();
  return useSWR<string[]>(
    enabled ? '/error-log/platforms' : null,
    async (url: string) => {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error('Failed to load error log platforms');
      }
      return res.json();
    }
  );
};
