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

  it.each(['USER', 'ADMIN'])('does not let %s restart a loop', async (role) => {
    expect(() =>
      controller.restartLoop(orgWithRole(role), {
        loop: SystemLoop.MISSED_POSTS,
      })
    ).toThrow(ForbiddenException);
    expect(restartLoop).not.toHaveBeenCalled();
  });

  it('lets a superadmin restart a loop', async () => {
    await controller.restartLoop(orgWithRole('SUPERADMIN'), {
      loop: SystemLoop.MISSED_POSTS,
    });
    expect(restartLoop).toHaveBeenCalledWith('missed-posts');
  });
});
