import { Injectable } from '@nestjs/common';
import { uniq } from 'lodash';
import { TemporalService } from 'nestjs-temporal-core';
import { Connection } from '@temporalio/client';
import { optionalTsToMs } from '@temporalio/common/lib/time';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { SystemStatusRepository } from '@gitroom/nestjs-libraries/database/prisma/system-status/system-status.repository';
import { SystemStatusRow } from '@gitroom/nestjs-libraries/dtos/system-status/system-status.dto';

const CHECK_TIMEOUT_MS = 3000;
// An idle worker polls about once a minute
const WORKER_GONE_MS = 2 * 60 * 1000;

// Temporal's TaskQueueType. Only the main worker takes workflow tasks, the
// platform workers are activity-only
const WORKFLOW_TASKS = 1;
const ACTIVITY_TASKS = 2;

@Injectable()
export class SystemStatusService {
  constructor(
    private _systemStatusRepository: SystemStatusRepository,
    private _temporalService: TemporalService
  ) {}

  async getStatus(org: string): Promise<SystemStatusRow[]> {
    const [providers, redis, temporal] = await Promise.all([
      this.attempt('database', () =>
        this._systemStatusRepository.getConnectedProviders(org)
      ),
      this.attempt('redis', async () => {
        await ioRedis.get('system-status');
        return true;
      }),
      this.attempt('temporal', () =>
        this.temporalCall((connection) =>
          connection.workflowService.getSystemInfo({})
        )
      ),
    ]);

    return [
      providers
        ? { key: 'database', state: 'ok', reason: 'The database is responding.' }
        : {
            key: 'database',
            state: 'problem',
            reason:
              'The database is not responding, so nothing can be saved or published. Check that the database container is running.',
          },
      redis
        ? { key: 'redis', state: 'ok', reason: 'Redis is responding.' }
        : {
            key: 'redis',
            state: 'problem',
            reason:
              'Redis is not responding, so parts of Postiz may hang or fail. Check that the Redis container is running.',
          },
      temporal
        ? { key: 'temporal', state: 'ok', reason: 'Temporal is responding.' }
        : {
            key: 'temporal',
            state: 'problem',
            reason:
              'Temporal is not responding, so no post can be published. Check that the Temporal container is running.',
          },
      ...(await Promise.all([
        this.orchestratorRow(!!temporal),
        ...this.platformRows(providers, !!temporal),
      ])),
    ];
  }

  private orchestratorRow(temporalUp: boolean) {
    return this.workerRow('orchestrator', 'main', WORKFLOW_TASKS, temporalUp, {
      ok: 'The orchestrator is connected and ready to publish.',
      problem:
        'The orchestrator is not connected, so no post can be published. Restart the Postiz container.',
    });
  }

  private platformRows(
    providers: string[] | undefined,
    temporalUp: boolean
  ): (SystemStatusRow | Promise<SystemStatusRow>)[] {
    if (!providers) {
      return [
        {
          key: 'workers',
          state: 'unknown',
          reason: 'Waiting for the database.',
        },
      ];
    }

    return uniq(providers.map((p) => p.split('-')[0].toLowerCase()))
      .sort()
      .map((queue) =>
        this.workerRow(`worker:${queue}`, queue, ACTIVITY_TASKS, temporalUp, {
          ok: 'The worker for this platform is connected.',
          // a worker stops polling while all its slots are taken
          problem:
            'The worker for this platform is not taking new posts. If a large upload is in progress, wait for it to finish. Otherwise restart the Postiz container.',
        })
      );
  }

  private async workerRow(
    key: string,
    queue: string,
    taskQueueType: number,
    temporalUp: boolean,
    reasons: { ok: string; problem: string }
  ): Promise<SystemStatusRow> {
    if (!temporalUp) {
      return { key, state: 'unknown', reason: 'Waiting for Temporal.' };
    }

    const response = await this.attempt(key, () =>
      this.temporalCall((connection) =>
        connection.workflowService.describeTaskQueue({
          namespace: process.env.TEMPORAL_NAMESPACE || 'default',
          taskQueue: { name: queue },
          taskQueueType,
        })
      )
    );
    if (!response) {
      return {
        key,
        state: 'unknown',
        reason:
          'Temporal did not say whether this worker is connected. If this does not clear, check the backend log.',
      };
    }

    const lastSeen = Math.max(
      0,
      ...response.pollers.map((p) => optionalTsToMs(p.lastAccessTime) || 0)
    );
    const connected = Date.now() - lastSeen <= WORKER_GONE_MS;
    return {
      key,
      state: connected ? 'ok' : 'problem',
      reason: connected ? reasons.ok : reasons.problem,
      ...(lastSeen ? { lastAt: new Date(lastSeen).toISOString() } : {}),
    };
  }

  // The deadline stops the SDK from retrying a call nobody waits for anymore
  private temporalCall<T>(call: (connection: Connection) => Promise<T>) {
    const connection = this._temporalService.client.getRawClient()
      .connection as Connection;
    return connection.withDeadline(Date.now() + CHECK_TIMEOUT_MS, () =>
      call(connection)
    );
  }

  // Undefined when the check fails or hangs. The error is only logged, it can
  // hold addresses and credentials.
  private async attempt<T>(
    name: string,
    run: () => Promise<T>
  ): Promise<T | undefined> {
    let timer: NodeJS.Timeout;
    try {
      return await Promise.race([
        run(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Timed out')),
            CHECK_TIMEOUT_MS
          );
        }),
      ]);
    } catch (err) {
      console.error(`Status check ${name} failed:`, err);
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
}
