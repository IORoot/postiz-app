import { Controller, ForbiddenException, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Organization, User } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { GetUserFromRequest } from '@gitroom/nestjs-libraries/user/user.from.request';
import { ErrorsService } from '@gitroom/nestjs-libraries/database/prisma/errors/errors.service';
import { ContainerLogsService } from '@gitroom/nestjs-libraries/services/container-logs.service';
import {
  GetContainerLogDto,
  GetErrorLogDto,
} from '@gitroom/nestjs-libraries/dtos/errors/error-log.dto';

type OrgWithRole = Organization & { users: { role: string }[] };

@ApiTags('Error log')
@Controller('/error-log')
export class ErrorLogController {
  constructor(
    private _errorsService: ErrorsService,
    private _containerLogsService: ContainerLogsService
  ) {}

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

  @Get('/containers')
  containers(@GetUserFromRequest() user: User) {
    this.assertSuperAdmin(user);
    return this._containerLogsService.listSources();
  }

  @Get('/containers/log')
  containerLog(
    @GetUserFromRequest() user: User,
    @Query() query: GetContainerLogDto
  ) {
    this.assertSuperAdmin(user);
    return this._containerLogsService.getLog(query);
  }

  // The logs cover the whole install, and every workspace creator has the
  // SUPERADMIN role, so this checks the user's own flag
  private assertSuperAdmin(user: User) {
    if (!user?.isSuperAdmin) {
      throw new ForbiddenException();
    }
  }

  private assertWorkspaceAdmin(org: OrgWithRole) {
    const role = org.users?.[0]?.role;
    if (!['ADMIN', 'SUPERADMIN'].includes(role)) {
      throw new ForbiddenException();
    }
  }
}
