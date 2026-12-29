import { Controller, Get } from '@nestjs/common';
import { GetUserFromRequest } from '@gitroom/nestjs-libraries/user/user.from.request';
import { Organization, User } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { ApiTags } from '@nestjs/swagger';

type OrgWithRole = Organization & { users: { role: string }[] };

@ApiTags('Notifications')
@Controller('/notifications')
export class NotificationsController {
  constructor(private _notificationsService: NotificationService) {}

  // Same workspace role check as the system status controller
  private isAdmin(org: OrgWithRole) {
    return ['ADMIN', 'SUPERADMIN'].includes(org.users?.[0]?.role);
  }

  @Get('/')
  async mainPageList(
    @GetUserFromRequest() user: User,
    @GetOrgFromRequest() organization: OrgWithRole
  ) {
    return this._notificationsService.getMainPageCount(
      organization.id,
      user.id,
      this.isAdmin(organization)
    );
  }

  @Get('/list')
  async notifications(
    @GetUserFromRequest() user: User,
    @GetOrgFromRequest() organization: OrgWithRole
  ) {
    return this._notificationsService.getNotifications(
      organization.id,
      user.id,
      this.isAdmin(organization)
    );
  }
}
