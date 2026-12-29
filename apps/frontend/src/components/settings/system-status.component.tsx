'use client';

import React, { FC, useCallback } from 'react';
import useSWR from 'swr';
import Link from 'next/link';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { capitalize } from 'lodash';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import {
  CheckmarkIcon,
  CloseCircleIcon,
} from '@gitroom/frontend/components/ui/icons';
import { SystemStatusRow } from '@gitroom/nestjs-libraries/dtos/system-status/system-status.dto';

dayjs.extend(relativeTime);

const REFRESH_MS = 30 * 1000;

const useSystemStatus = () => {
  const fetch = useFetch();
  const load = useCallback(async () => {
    // a backend that accepts the request but never answers counts as down
    const response = await fetch('/system-status', {
      signal: AbortSignal.timeout(15 * 1000),
    });
    if (!response.ok) {
      throw new Error('Failed to load the system status');
    }
    return response.json() as Promise<SystemStatusRow[]>;
  }, []);
  return useSWR('system-status', load, {
    refreshInterval: REFRESH_MS,
    // SWR stops the interval after an error and backs off for minutes
    onErrorRetry: (_error, _key, _config, revalidate, { retryCount }) => {
      setTimeout(() => revalidate({ retryCount }), REFRESH_MS);
    },
  });
};

const StateLabel: FC<{ state: SystemStatusRow['state'] }> = ({ state }) => {
  const t = useT();
  return (
    <div className="flex items-center gap-[8px] w-[100px] shrink-0 text-[14px]">
      <span
        aria-hidden="true"
        className="flex w-[15px] justify-center text-green-600"
      >
        {state === 'ok' && <CheckmarkIcon />}
        {state === 'problem' && <CloseCircleIcon />}
        {state === 'unknown' && <span className="text-textItemBlur">?</span>}
      </span>
      {state === 'ok' && t('system_status_ok', 'OK')}
      {state === 'problem' && t('system_status_problem', 'Problem')}
      {state === 'unknown' && t('system_status_unknown', 'Unknown')}
    </div>
  );
};

const StatusTime: FC<{ date: string }> = ({ date }) => (
  <time dateTime={date} title={dayjs(date).format('MMM D, YYYY h:mm:ss A')}>
    {dayjs(date).fromNow()}
  </time>
);

const PostsGroup: FC<{
  rows: SystemStatusRow[];
  labelOf: (key: string) => string;
}> = ({ rows, labelOf }) => {
  const t = useT();
  return (
    <div className="bg-sixth border-fifth border rounded-[4px] p-[24px] flex flex-col gap-[16px]">
      <div>{t('system_status_posts', 'Posts')}</div>
      {rows.map((row) => (
        <div key={row.key} className="flex gap-[16px]">
          <StateLabel state={row.state} />
          <div className="flex flex-col flex-1 min-w-0">
            <div className="text-[14px]">{labelOf(row.key)}</div>
            <div className="text-[12px] text-textItemBlur">{row.reason}</div>
            {!!row.posts?.length && (
              <ul className="flex flex-col gap-[8px] mt-[8px]">
                {row.posts.map((post) => (
                  <li key={post.id} className="text-[12px]">
                    <div className="text-[14px] truncate">
                      {stripHtmlValidation('none', post.content).trim() ||
                        t('no_content', 'no content')}
                    </div>
                    <div className="text-textItemBlur">
                      {post.channel} ({capitalize(post.platform)}),{' '}
                      <StatusTime date={post.publishDate} />
                    </div>
                    {!!post.reason && (
                      <div className="break-words">{post.reason}</div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {row.key === 'posts:failed' && !!row.posts?.length && (
              <Link
                href="/error-log"
                className="text-[12px] underline mt-[8px] self-start"
              >
                {t('system_status_error_log', 'Open the error log')}
              </Link>
            )}
          </div>
        </div>
      ))}
    </div>
  );
};

export const SystemStatusComponent: FC = () => {
  const t = useT();
  const { data: rows, error } = useSystemStatus();

  const labels: Record<string, string> = {
    database: t('system_status_database', 'Database'),
    redis: t('system_status_redis', 'Redis'),
    temporal: t('system_status_temporal', 'Temporal'),
    orchestrator: t('system_status_orchestrator', 'Orchestrator'),
    workers: t('system_status_workers', 'Platform workers'),
    'posts:last': t('system_status_posts_last', 'Last published'),
    'posts:next': t('system_status_posts_next', 'Next due'),
    'posts:overdue': t('system_status_posts_overdue', 'Overdue posts'),
    'posts:failed': t('system_status_posts_failed', 'Recently failed posts'),
  };
  const isPostRow = (row: SystemStatusRow) => row.key.startsWith('posts:');
  const labelOf = (key: string) =>
    labels[key] ||
    t('system_status_worker', 'Platform worker: {{platform}}', {
      platform: capitalize(key.replace('worker:', '')),
    });
  const namesOf = (state: SystemStatusRow['state']) =>
    (rows || [])
      .filter((row) => row.state === state)
      .map((row) => labelOf(row.key))
      .join(', ');
  const problems = namesOf('problem');
  const unknowns = namesOf('unknown');

  return (
    <div className="flex flex-col gap-[16px]">
      <h3 className="text-[20px]">{t('system_status', 'Status')}</h3>

      {!rows && !error && <LoadingComponent />}

      {/* old rows would look current, so an error replaces them */}
      {(!!error || !!rows) && (
        <div
          role="status"
          className="bg-sixth border-fifth border rounded-[4px] p-[16px] text-[14px]"
        >
          {error
            ? t(
                'system_status_unreachable',
                'Postiz cannot reach its backend, so the status is not known. Check that the Postiz container is running. This page keeps trying every 30 seconds.'
              )
            : problems
            ? t('system_status_attention', 'Needs attention: {{names}}', {
                names: problems,
              })
            : unknowns
            ? t('system_status_unknown_some', 'Could not check: {{names}}', {
                names: unknowns,
              })
            : t('system_status_all_ok', 'Everything is running')}
        </div>
      )}

      {!!rows && !error && (
        <div className="bg-sixth border-fifth border rounded-[4px] p-[24px] flex flex-col gap-[16px]">
          <div>{t('system_status_services', 'Services')}</div>
          {rows.filter((row) => !isPostRow(row)).map((row) => (
            <div key={row.key} className="flex gap-[16px]">
              <StateLabel state={row.state} />
              <div className="flex flex-col min-w-0">
                <div className="text-[14px]">{labelOf(row.key)}</div>
                <div className="text-[12px] text-textItemBlur">
                  {row.reason}
                </div>
                {!!row.lastAt && (
                  <div className="text-[12px] text-textItemBlur">
                    {t('system_status_last_seen', 'Last seen')}{' '}
                    <StatusTime date={row.lastAt} />
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {!!rows && !error && (
        <PostsGroup rows={rows.filter(isPostRow)} labelOf={labelOf} />
      )}
    </div>
  );
};
