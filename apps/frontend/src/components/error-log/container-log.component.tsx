'use client';

import React, { FC, ReactNode, useState } from 'react';
import { useDebounce } from 'use-debounce';
import { Button } from '@gitroom/react/form/button';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import { useContainerLog } from '@gitroom/frontend/components/error-log/use.error.log';

const ROW_GRID = 'grid grid-cols-[170px_1fr] gap-[12px] px-[12px] text-[13px]';

export const ContainerLog: FC<{ source: string; sourceFilter: ReactNode }> = ({
  source,
  sourceFilter,
}) => {
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [searchFor] = useDebounce(search.trim(), 300);
  const [paused, setPaused] = useState(false);

  const { data, isLoading, error, mutate } = useContainerLog(
    { source, errorsOnly, search: searchFor },
    paused
  );

  const togglePaused = () => {
    // After an error SWR does not start the interval again by itself
    if (paused) {
      mutate();
    }
    setPaused(!paused);
  };

  return (
    <div className="flex flex-col gap-[16px] text-textColor">
      <div className="flex items-center justify-between">
        <div className="text-[20px] font-[600]">Error log</div>
        <div className="text-[13px] opacity-70">
          {data ? `${data.lines.length} lines` : ''}
        </div>
      </div>

      <div className="flex flex-wrap gap-[12px] items-end bg-newBgColorInner border border-newTableBorder rounded-[8px] p-[12px]">
        {sourceFilter}

        <div className="flex flex-col gap-[6px]">
          <label
            htmlFor="container-log-search"
            className="text-[12px] opacity-70"
          >
            Search
          </label>
          <input
            id="container-log-search"
            type="text"
            maxLength={200}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="bg-newBgColorInner h-[38px] border border-newTableBorder rounded-[8px] px-[10px] text-[14px] text-textColor min-w-[220px]"
          />
        </div>

        <label className="flex items-center gap-[8px] h-[38px] text-[14px] cursor-pointer">
          <input
            type="checkbox"
            checked={errorsOnly}
            onChange={(e) => setErrorsOnly(e.target.checked)}
          />
          Errors only
        </label>

        <Button secondary onClick={togglePaused}>
          {paused ? 'Resume' : 'Pause'}
        </Button>
      </div>

      <div className="text-[13px] opacity-70">
        Newest first, from the last 5,000 lines of the container.
        {errorsOnly &&
          ' Errors only looks for words like "error" and "failed", so it can miss some.'}
      </div>

      {error && (
        <div role="alert" className="text-red-400">
          Failed to load the container log.
        </div>
      )}

      {isLoading && !data ? (
        <LoadingComponent />
      ) : !data ? null : data.lines.length === 0 ? (
        <div className="opacity-70">No lines found.</div>
      ) : (
        <div className="border border-newTableBorder rounded-[8px] overflow-hidden">
          <div
            className={`${ROW_GRID} py-[10px] bg-newBgColorInner text-[12px] uppercase opacity-70 border-b border-newTableBorder`}
          >
            <div>Time</div>
            <div>Line</div>
          </div>
          <div className="py-[6px]">
            {data.lines.map((line, index) => (
              <div
                key={`${line.time}-${index}`}
                className={`${ROW_GRID} py-[3px]`}
              >
                <div className="opacity-90">
                  {new Date(line.time).toLocaleString()}
                </div>
                <div className="min-w-0 break-words whitespace-pre-wrap font-mono text-[12px] opacity-90">
                  {line.text}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
