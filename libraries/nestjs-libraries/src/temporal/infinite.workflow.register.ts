import { Global, Injectable, Module, OnModuleInit } from '@nestjs/common';
import { TemporalService } from 'nestjs-temporal-core';
import type { WorkflowStartOptions } from '@temporalio/client';
import { SystemLoop } from '@gitroom/nestjs-libraries/dtos/system-status/system-status.dto';

export const LOOPS = {
  [SystemLoop.MISSED_POSTS]: {
    type: 'missingPostWorkflow',
    workflowId: 'missing-post-workflow',
  },
  [SystemLoop.PIPELINE_SCHEDULER]: {
    type: 'pipelineSchedulerWorkflowV2',
    workflowId: 'pipeline-scheduler-workflow-v2',
  },
};

export const loopsEnabled = () => !!process.env.RUN_CRON;

// A function, because the register is only provided in the backend. Rejects
// when the loop is already running, unless the conflict policy says otherwise.
export const startLoop = async (
  temporalService: TemporalService,
  loop: SystemLoop,
  options: Pick<WorkflowStartOptions, 'workflowIdConflictPolicy'> = {}
) => {
  const { type, workflowId } = LOOPS[loop];
  await temporalService.client?.getRawClient()?.workflow?.start(type, {
    workflowId,
    taskQueue: 'main',
    ...options,
  });
};

export const isAlreadyStarted = (error: unknown): boolean => {
  const value = error as { name?: string; message?: string };
  return (
    value?.name === 'WorkflowExecutionAlreadyStartedError' ||
    !!value?.message?.toLowerCase().includes('already started')
  );
};

@Injectable()
export class InfiniteWorkflowRegister implements OnModuleInit {
  constructor(private _temporalService: TemporalService) {}

  async onModuleInit(): Promise<void> {
    if (loopsEnabled()) {
      await this.startWorkflow(SystemLoop.MISSED_POSTS);
      await this.startWorkflow(SystemLoop.PIPELINE_SCHEDULER);
    }
  }

  // Each start is independent: a failure here must not stop the next one.
  private async startWorkflow(loop: SystemLoop): Promise<void> {
    const { workflowId } = LOOPS[loop];
    try {
      await startLoop(this._temporalService, loop);
    } catch (err) {
      if (isAlreadyStarted(err)) {
        console.info(`Workflow ${workflowId} is already running`);
        return;
      }
      console.error(`Could not start workflow ${workflowId}:`, err);
    }
  }
}

@Global()
@Module({
  imports: [],
  controllers: [],
  providers: [InfiniteWorkflowRegister],
  get exports() {
    return this.providers;
  },
})
export class InfiniteWorkflowRegisterModule {}
