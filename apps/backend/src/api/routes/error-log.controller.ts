import { Controller, ForbiddenException, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { ErrorsService } from '@gitroom/nestjs-libraries/database/prisma/errors/errors.service';
import { GetErrorLogDto } from '@gitroom/nestjs-libraries/dtos/errors/error-log.dto';

type OrgWithRole = Organization & { users: { role: string }[] };

@ApiTags('Error log')
@Controller('/error-log')
export class ErrorLogController {
  constructor(private _errorsService: ErrorsService) {}

  // Same workspace role check as the cleanup controller
  @Get('/')
  list(@GetOrgFromRequest() org: OrgWithRole, @Query() query: GetErrorLogDto) {
    this.assertWorkspaceAdmin(org);
    return this._errorsService.listWorkspaceErrors(org.id, query);
  }

  // Platforms in this workspace's error rows, for the platform filter
  @Get('/platforms')
  platforms(@GetOrgFromRequest() org: OrgWithRole) {
    this.assertWorkspaceAdmin(org);
    return this._errorsService.listWorkspacePlatforms(org.id);
  }

  private assertWorkspaceAdmin(org: OrgWithRole) {
    const role = org.users?.[0]?.role;
    if (!['ADMIN', 'SUPERADMIN'].includes(role)) {
      throw new ForbiddenException();
    }
  }
}
