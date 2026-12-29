'use client';

import React, { useCallback, useState } from 'react';
import { Slider } from '@gitroom/react/form/slider';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  asksBeforeClosing,
  setAsksBeforeClosing,
} from '@gitroom/frontend/components/layout/new-modal';

const ClosePromptComponent = () => {
  const t = useT();
  const [value, setValue] = useState<'on' | 'off'>(
    asksBeforeClosing() ? 'on' : 'off'
  );

  const change = useCallback((newValue: 'on' | 'off') => {
    setValue(newValue);
    setAsksBeforeClosing(newValue);
  }, []);

  return (
    <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px] flex flex-col gap-[24px]">
      <div className="mt-[4px]">{t('closing_windows', 'Closing Windows')}</div>
      <div className="flex items-center justify-between">
        <div className="flex flex-col">
          <div className="text-[14px]">
            {t('ask_before_closing', 'Ask before closing')}
          </div>
          <div className="text-[12px] text-textItemBlur">
            {t(
              'ask_before_closing_description',
              'Show "Are you sure?" when you close a window. When this is off, windows close straight away and unsaved changes are lost. Saved for this browser only.'
            )}
          </div>
        </div>
        <Slider value={value} onChange={change} fill={true} />
      </div>
    </div>
  );
};

export default ClosePromptComponent;
