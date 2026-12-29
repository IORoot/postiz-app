import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';

@Injectable()
export class SystemStatusRepository {
  constructor(private _integration: PrismaRepository<'integration'>) {}

  async getConnectedProviders(org: string) {
    const integrations = await this._integration.model.integration.findMany({
      where: {
        organizationId: org,
        deletedAt: null,
        disabled: false,
        inBetweenSteps: false,
      },
      distinct: ['providerIdentifier'],
      select: { providerIdentifier: true },
    });
    return integrations.map((p) => p.providerIdentifier);
  }
}
