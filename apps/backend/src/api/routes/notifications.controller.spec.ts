import { NotificationsRepository } from '@gitroom/nestjs-libraries/database/prisma/notifications/notifications.repository';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { NotificationsController } from './notifications.controller';

const orgWithRole = (role?: string) =>
  ({ id: 'org-1', users: role ? [{ role }] : [] } as any);
const user = { id: 'user-1' } as any;

const setup = async () => {
  const rows: any[] = [];
  const find = async ({ where }: any): Promise<any[]> =>
    rows.filter(
      (row) =>
        row.organizationId === where.organizationId &&
        (where.adminOnly === undefined || row.adminOnly === where.adminOnly)
    );
  const repository = new NotificationsRepository(
    {
      model: {
        notifications: {
          // adminOnly has a default in the database
          create: async ({ data }: any) => {
            rows.push({ adminOnly: false, ...data });
          },
          findMany: find,
          count: async (query: any) => (await find(query)).length,
        },
      },
    } as any,
    {
      model: {
        user: {
          findFirst: async () => ({ lastReadNotifications: new Date(0) }),
          update: async (): Promise<any> => undefined,
        },
      },
    } as any
  );
  const service = new NotificationService(
    repository,
    {} as any,
    {} as any,
    {} as any
  );
  await service.inAppNotification('org-1', 'Published', 'A post went out');
  await service.adminNotification('org-1', 'Redis is down');
  return { service, controller: new NotificationsController(service) };
};

const contents = (list: { notifications: { content: string }[] }) =>
  list.notifications.map(({ content }) => content);

describe('NotificationsController', () => {
  it.each(['ADMIN', 'SUPERADMIN'])(
    'shows and counts admin-only notifications for %s',
    async (role) => {
      const { controller } = await setup();

      expect(
        contents(await controller.notifications(user, orgWithRole(role)))
      ).toEqual(['A post went out', 'Redis is down']);
      expect(await controller.mainPageList(user, orgWithRole(role))).toEqual({
        total: 2,
      });
    }
  );

  it.each(['USER', undefined])(
    'neither shows nor counts them for role %s',
    async (role) => {
      const { controller } = await setup();

      expect(
        contents(await controller.notifications(user, orgWithRole(role)))
      ).toEqual(['A post went out']);
      expect(await controller.mainPageList(user, orgWithRole(role))).toEqual({
        total: 1,
      });
    }
  );

  it('never puts them in the list of the public API', async () => {
    const { service } = await setup();
    const page = await service.getNotificationsPaginated('org-1', 0);

    expect(contents(page)).toEqual(['A post went out']);
    expect(page.total).toBe(1);
  });
});
