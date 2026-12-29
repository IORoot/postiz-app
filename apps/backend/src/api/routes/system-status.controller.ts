import { Controller, ForbiddenException, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { SystemStatusService } from '@gitroom/nestjs-libraries/database/prisma/system-status/system-status.service';

type OrgWithRole = Organization & { users: { role: string }[] };

@ApiTags('System status')
@Controller('/system-status')
export class SystemStatusController {
  constructor(private _systemStatusService: SystemStatusService) {}

  // Same workspace role check as the cleanup controller
  @Get('/')
  getStatus(@GetOrgFromRequest() org: OrgWithRole) {
    this.assertWorkspaceAdmin(org);
    return this._systemStatusService.getStatus(org.id);
  }

  private assertWorkspaceAdmin(org: OrgWithRole) {
    const role = org.users?.[0]?.role;
    if (!['ADMIN', 'SUPERADMIN'].includes(role)) {
      throw new ForbiddenException();
    }
  }
}
