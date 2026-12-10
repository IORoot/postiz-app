import { ForbiddenException } from '@nestjs/common';
import { ErrorLogController } from './error-log.controller';

const orgWithRole = (role: string) =>
  ({ id: 'org-1', users: [{ role }] } as any);

describe('ErrorLogController', () => {
  const service = {
    listWorkspaceErrors: jest.fn().mockResolvedValue({ items: [], total: 0 }),
  };
  const controller = new ErrorLogController(service as any);

  beforeEach(() => {
    service.listWorkspaceErrors.mockClear();
  });

  it('refuses a plain workspace member', () => {
    expect(() => controller.list(orgWithRole('USER'), {} as any)).toThrow(
      ForbiddenException
    );
    expect(service.listWorkspaceErrors).not.toHaveBeenCalled();
  });

  it('lets a workspace admin read the error log for their own workspace', async () => {
    const query = { page: 1, platform: 'x' } as any;

    await expect(
      controller.list(orgWithRole('ADMIN'), query)
    ).resolves.toEqual({ items: [], total: 0 });
    expect(service.listWorkspaceErrors).toHaveBeenCalledWith('org-1', query);
  });

  it('lets the workspace owner (superadmin role) read it too', async () => {
    await expect(
      controller.list(orgWithRole('SUPERADMIN'), {} as any)
    ).resolves.toEqual({ items: [], total: 0 });
  });
});
