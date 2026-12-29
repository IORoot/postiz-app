'use client';

import React, { FC, useState } from 'react';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { Button } from '@gitroom/react/form/button';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import { useIntegrationList } from '@gitroom/frontend/components/launches/helpers/use.integration.list';
import { ContainerLog } from '@gitroom/frontend/components/error-log/container-log.component';
import {
  ErrorLogItem,
  useContainerLogSources,
  useErrorLog,
  useErrorLogPlatforms,
} from '@gitroom/frontend/components/error-log/use.error.log';
import {
  errorLogPostStatus,
  formatErrorLogBody,
} from '@gitroom/frontend/components/error-log/error-log.utils';

const ROW_GRID =
  'grid grid-cols-[170px_110px_180px_1fr_150px_110px] gap-[12px] px-[12px] py-[10px] text-[13px]';

const ErrorLogRow: FC<{ item: ErrorLogItem }> = ({ item }) => {
  const [expanded, setExpanded] = useState(false);
  const status = errorLogPostStatus(item.post);
  const channel = item.post.integration;

  return (
    <div
      className={`${ROW_GRID} border-b border-newTableBorder last:border-b-0 items-start`}
    >
      <div className="opacity-90">
        {new Date(item.createdAt).toLocaleString()}
      </div>
      <div>{item.platform}</div>
      <div className="break-all">
        {channel ? channel.customName || channel.name : '—'}
      </div>
      <div className="min-w-0">
        <div className="break-words whitespace-pre-wrap font-mono text-[12px] opacity-90">
          {item.message}
        </div>
        <button
          type="button"
          className="mt-[6px] text-[12px] underline opacity-70 hover:opacity-100"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Hide raw body' : 'Show raw body'}
        </button>
        {expanded && (
          <pre className="mt-[8px] text-[12px] bg-sixth p-[12px] rounded overflow-auto max-h-[40vh] whitespace-pre-wrap break-all">
            {formatErrorLogBody(item.body)}
          </pre>
        )}
      </div>
      <div>
        <a
          href={`/p/${item.post.id}?share=true`}
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
        >
          Open post
        </a>
      </div>
      <div
        className={
          status.resolved ? 'text-green-400 font-[600]' : 'opacity-90'
        }
      >
        {status.label}
      </div>
    </div>
  );
};

export const ErrorLogComponent: FC = () => {
  const user = useUser();
  const isAdmin = user?.role === 'ADMIN' || user?.role === 'SUPERADMIN';
  const { data: integrations } = useIntegrationList();
  const { data: errorPlatforms } = useErrorLogPlatforms(isAdmin);

  // Container logs cover the whole install, so not for workspace admins
  const { data: sources, error: sourcesError } = useContainerLogSources(
    isAdmin && !!user?.isSuperAdmin
  );

  // empty is the post errors
  const [source, setSource] = useState('');
  const [page, setPage] = useState(0);
  const [integrationId, setIntegrationId] = useState('');
  const [platform, setPlatform] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const { data, isLoading, error } = useErrorLog(
    { page, integrationId, platform, from, to },
    isAdmin
  );

  if (!isAdmin) {
    return (
      <div className="text-textColor p-[20px]">
        You do not have access to this page.
      </div>
    );
  }

  const sourceFilter = !!sources?.length && (
    <div className="flex flex-col gap-[6px]">
      <label htmlFor="error-log-source" className="text-[12px] opacity-70">
        Source
      </label>
      <select
        id="error-log-source"
        value={source}
        onChange={(e) => setSource(e.target.value)}
        className="bg-newBgColorInner h-[38px] border border-newTableBorder rounded-[8px] px-[10px] text-[14px] text-textColor min-w-[180px]"
      >
        <option value="">Post errors</option>
        {sources.map((s) => (
          <option key={s.key} value={s.key}>
            {s.label}
          </option>
        ))}
      </select>
    </div>
  );

  if (source) {
    return (
      <ContainerLog key={source} source={source} sourceFilter={sourceFilter} />
    );
  }

  const platforms = errorPlatforms || [];

  const resetPage = () => setPage(0);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <div className="flex flex-col gap-[16px] text-textColor">
      <div className="flex items-center justify-between">
        <div className="text-[20px] font-[600]">Error log</div>
        <div className="text-[13px] opacity-70">
          {data ? `${data.total} total` : ''}
        </div>
      </div>

      <div className="flex flex-wrap gap-[12px] items-end bg-newBgColorInner border border-newTableBorder rounded-[8px] p-[12px]">
        {sourceFilter}
        <div className="flex flex-col gap-[6px]">
          <div className="text-[12px] opacity-70">Channel</div>
          <select
            value={integrationId}
            onChange={(e) => {
              resetPage();
              setIntegrationId(e.target.value);
            }}
            className="bg-newBgColorInner h-[38px] border border-newTableBorder rounded-[8px] px-[10px] text-[14px] text-textColor min-w-[180px]"
          >
            <option value="">All channels</option>
            {(integrations || []).map((i: { id: string; name: string; customName: string | null }) => (
              <option key={i.id} value={i.id}>
                {i.customName || i.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-[6px]">
          <div className="text-[12px] opacity-70">Platform</div>
          <select
            value={platform}
            onChange={(e) => {
              resetPage();
              setPlatform(e.target.value);
            }}
            className="bg-newBgColorInner h-[38px] border border-newTableBorder rounded-[8px] px-[10px] text-[14px] text-textColor min-w-[160px]"
          >
            <option value="">All platforms</option>
            {platforms.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-[6px]">
          <div className="text-[12px] opacity-70">From</div>
          <input
            type="date"
            value={from}
            onChange={(e) => {
              resetPage();
              setFrom(e.target.value);
            }}
            className="bg-newBgColorInner h-[38px] border border-newTableBorder rounded-[8px] px-[10px] text-[14px] text-textColor"
          />
        </div>

        <div className="flex flex-col gap-[6px]">
          <div className="text-[12px] opacity-70">To</div>
          <input
            type="date"
            value={to}
            onChange={(e) => {
              resetPage();
              setTo(e.target.value);
            }}
            className="bg-newBgColorInner h-[38px] border border-newTableBorder rounded-[8px] px-[10px] text-[14px] text-textColor"
          />
        </div>

        <Button
          secondary
          onClick={() => {
            resetPage();
            setIntegrationId('');
            setPlatform('');
            setFrom('');
            setTo('');
          }}
        >
          Clear filters
        </Button>
      </div>

      {sourcesError && (
        <div className="text-[13px] opacity-70">
          Container logs are unavailable: Postiz could not read them from
          Docker.
        </div>
      )}

      {isLoading ? (
        <LoadingComponent />
      ) : error ? (
        <div className="text-red-400">Failed to load the error log.</div>
      ) : !data || data.items.length === 0 ? (
        <div className="opacity-70">No errors found.</div>
      ) : (
        <div className="border border-newTableBorder rounded-[8px] overflow-hidden">
          <div
            className={`${ROW_GRID} bg-newBgColorInner text-[12px] uppercase opacity-70 border-b border-newTableBorder`}
          >
            <div>Time</div>
            <div>Platform</div>
            <div>Channel</div>
            <div>Message</div>
            <div>Post</div>
            <div>Status</div>
          </div>
          {data.items.map((item) => (
            <ErrorLogRow key={item.id} item={item} />
          ))}
        </div>
      )}

      <div className="flex items-center justify-between">
        <div className="text-[13px] opacity-70">
          Page {page + 1} of {totalPages}
        </div>
        <div className="flex gap-[8px]">
          <Button
            secondary
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            Previous
          </Button>
          <Button
            disabled={!data?.hasMore}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
};
