'use client';

import { useRef } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import {
  buildContainerLogQuery,
  buildErrorLogQuery,
  ContainerLogFilters,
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

export interface ContainerLogSource {
  key: string;
  label: string;
}

export interface ContainerLogResponse {
  // newest first
  lines: { time: string; text: string }[];
}

const CONTAINER_LOG_REFRESH_MS = 5000;

// Only for install-wide super admins (enabled). Empty when the Docker proxy is
// not set up.
export const useContainerLogSources = (enabled: boolean) => {
  const fetch = useFetch();
  return useSWR<ContainerLogSource[]>(
    enabled ? '/error-log/containers' : null,
    async (url: string) => {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error('Failed to load the container log sources');
      }
      return res.json();
    }
  );
};

export const useContainerLog = (
  filters: ContainerLogFilters,
  paused: boolean
) => {
  const fetch = useFetch();
  // A retry can be waiting when the log is paused
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  return useSWR<ContainerLogResponse>(
    `/error-log/containers/log?${buildContainerLogQuery(filters)}`,
    async (url: string) => {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error('Failed to load the container log');
      }
      return res.json();
    },
    {
      refreshInterval: paused ? 0 : CONTAINER_LOG_REFRESH_MS,
      revalidateOnFocus: !paused,
      revalidateOnReconnect: !paused,
      keepPreviousData: true,
      // SWR stops the interval after an error and backs off for minutes
      onErrorRetry: (_error, _key, _config, revalidate, { retryCount }) => {
        setTimeout(() => {
          if (!pausedRef.current) {
            revalidate({ retryCount });
          }
        }, CONTAINER_LOG_REFRESH_MS);
      },
    }
  );
};
