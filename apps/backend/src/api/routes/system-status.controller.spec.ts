import { ForbiddenException } from '@nestjs/common';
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
  const controller = new SystemStatusController({ getStatus } as any);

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
});
