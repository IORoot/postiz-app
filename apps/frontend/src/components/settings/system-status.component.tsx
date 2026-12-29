'use client';

import React, { FC, useCallback, useState } from 'react';
import useSWR from 'swr';
import Link from 'next/link';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { capitalize } from 'lodash';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { Button } from '@gitroom/react/form/button';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import {
  CheckmarkIcon,
  CloseCircleIcon,
} from '@gitroom/frontend/components/ui/icons';
import {
  SystemLoop,
  SystemStatusRow,
} from '@gitroom/nestjs-libraries/dtos/system-status/system-status.dto';

dayjs.extend(relativeTime);

const isLoop = (row: SystemStatusRow) =>
  Object.values<string>(SystemLoop).includes(row.key);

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
        {state === 'off' && <span className="text-textItemBlur">-</span>}
      </span>
      {state === 'ok' && t('system_status_ok', 'OK')}
      {state === 'problem' && t('system_status_problem', 'Problem')}
      {state === 'unknown' && t('system_status_unknown', 'Unknown')}
      {state === 'off' && t('system_status_off', 'Off')}
    </div>
  );
};

const StatusTime: FC<{ date: string }> = ({ date }) => (
  <time dateTime={date} title={dayjs(date).format('MMM D, YYYY h:mm:ss A')}>
    {dayjs(date).fromNow()}
  </time>
);

const RowTime: FC<{ label: string; at?: string }> = ({ label, at }) =>
  at ? (
    <div className="text-[12px] text-textItemBlur">
      {label}{' '}
      <StatusTime date={at} />
    </div>
  ) : null;

const RestartButton: FC<{ loop: string; onDone: () => Promise<unknown> }> = ({
  loop,
  onDone,
}) => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const [loading, setLoading] = useState(false);

  const restart = useCallback(async () => {
    if (
      !(await deleteDialog(
        t(
          'system_status_restart_confirm',
          'This ends the current run and starts a new one, for every workspace. Posts already in progress are not affected.'
        ),
        t('system_status_restart_yes', 'Yes, restart')
      ))
    ) {
      return;
    }
    setLoading(true);
    try {
      const response = await fetch('/system-status/restart', {
        method: 'POST',
        body: JSON.stringify({ loop }),
      });
      if (!response.ok) {
        throw new Error('Failed to restart');
      }
      toaster.show(t('system_status_restarted', 'Restarted'), 'success');
      await onDone();
    } catch {
      toaster.show(
        t(
          'system_status_restart_failed',
          'The restart could not be confirmed. Check the status, then try again.'
        ),
        'warning'
      );
    } finally {
      setLoading(false);
    }
  }, [t, loop, onDone]);

  return (
    <Button type="button" loading={loading} onClick={restart}>
      {t('system_status_restart', 'Restart')}
    </Button>
  );
};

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
  const user = useUser();
  const { data: rows, error, mutate } = useSystemStatus();

  const labels: Record<string, string> = {
    database: t('system_status_database', 'Database'),
    redis: t('system_status_redis', 'Redis'),
    temporal: t('system_status_temporal', 'Temporal'),
    orchestrator: t('system_status_orchestrator', 'Orchestrator'),
    workers: t('system_status_workers', 'Platform workers'),
    [SystemLoop.PIPELINE_SCHEDULER]: t(
      'system_status_pipeline_scheduler',
      'Pipeline scheduler'
    ),
    [SystemLoop.MISSED_POSTS]: t(
      'system_status_missed_posts',
      'Missed-post check'
    ),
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
  const off = namesOf('off');
  const groups = [
    {
      title: t('system_status_services', 'Services'),
      rows: (rows || []).filter((row) => !isLoop(row) && !isPostRow(row)),
    },
    {
      title: t('system_status_loops', 'Background loops'),
      rows: (rows || []).filter(isLoop),
    },
  ];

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
            : off
            ? t('system_status_off_some', 'Turned off: {{names}}', {
                names: off,
              })
            : t('system_status_all_ok', 'Everything is running')}
        </div>
      )}

      {!!rows &&
        !error &&
        groups.map((group) => (
          <div
            key={group.title}
            className="bg-sixth border-fifth border rounded-[4px] p-[24px] flex flex-col gap-[16px]"
          >
            <div>{group.title}</div>
            {group.rows.map((row) => (
              <div key={row.key} className="flex gap-[16px]">
                <StateLabel state={row.state} />
                <div className="flex flex-col flex-1 min-w-0">
                  <div className="text-[14px]">{labelOf(row.key)}</div>
                  <div className="text-[12px] text-textItemBlur">
                    {row.reason}
                  </div>
                  <RowTime
                    label={
                      isLoop(row)
                        ? t('system_status_last_check', 'Last check')
                        : t('system_status_last_seen', 'Last seen')
                    }
                    at={row.lastAt}
                  />
                  <RowTime
                    label={t('system_status_next_check', 'Next check')}
                    at={row.nextAt}
                  />
                </div>
                {isLoop(row) &&
                  ['ok', 'problem'].includes(row.state) &&
                  user?.role === 'SUPERADMIN' && (
                    <RestartButton loop={row.key} onDone={mutate} />
                  )}
              </div>
            ))}
          </div>
        ))}

      {!!rows && !error && (
        <PostsGroup rows={rows.filter(isPostRow)} labelOf={labelOf} />
      )}
    </div>
  );
};
