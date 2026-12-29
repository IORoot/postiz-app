import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SystemStatusService } from '@gitroom/nestjs-libraries/database/prisma/system-status/system-status.service';

// Not in the database module: the orchestrator loads that one too, and it
// cannot report its own failure
@Injectable()
export class SystemStatusMonitor {
  constructor(private _systemStatusService: SystemStatusService) {}

  // waitForCompletion skips a run while the previous one is still going
  @Cron(CronExpression.EVERY_MINUTE, { waitForCompletion: true })
  async run() {
    await this._systemStatusService.monitor();
  }
}
