import { ForbiddenException } from '@nestjs/common';
import { SystemLoop } from '@gitroom/nestjs-libraries/dtos/system-status/system-status.dto';
import { SystemStatusController } from './system-status.controller';

const orgWithRole = (role: string) => ({ id: 'org-1', users: [{ role }] } as any);

// The DTO module pulls in an ESM-only HTML sanitizer that the status never uses.
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { sanitize: (value: string) => value, addHook: () => undefined },
}));

describe('SystemStatusController', () => {
  const rows = [{ key: 'redis', state: 'ok', reason: 'Redis is responding.' }];
  const getStatus = jest.fn().mockResolvedValue(rows);
  const restartLoop = jest.fn().mockResolvedValue(undefined);
  const controller = new SystemStatusController({
    getStatus,
    restartLoop,
  } as any);

  it('rejects a plain member', () => {
    expect(() => controller.getStatus(orgWithRole('USER'))).toThrow(
      ForbiddenException
    );
    expect(getStatus).not.toHaveBeenCalled();
  });

  it.each(['ADMIN', 'SUPERADMIN'])('answers for %s', async (role) => {
    await expect(controller.getStatus(orgWithRole(role))).resolves.toEqual(
      rows
    );
    expect(getStatus).toHaveBeenCalledWith('org-1');
  });

  // Every workspace creator has the SUPERADMIN role, so only the user flag counts
  it('does not let a user without the install-wide flag restart a loop', () => {
    expect(() =>
      controller.restartLoop({ isSuperAdmin: false } as any, {
        loop: SystemLoop.MISSED_POSTS,
      })
    ).toThrow(ForbiddenException);
    expect(restartLoop).not.toHaveBeenCalled();
  });

  it('lets an install-wide super admin restart a loop', async () => {
    await controller.restartLoop({ isSuperAdmin: true } as any, {
      loop: SystemLoop.MISSED_POSTS,
    });
    expect(restartLoop).toHaveBeenCalledWith('missed-posts');
  });
});
