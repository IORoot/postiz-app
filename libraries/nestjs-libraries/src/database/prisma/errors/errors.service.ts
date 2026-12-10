import { Injectable } from '@nestjs/common';
import { ErrorsRepository } from '@gitroom/nestjs-libraries/database/prisma/errors/errors.repository';

@Injectable()
export class ErrorsService {
  constructor(private _errorsRepository: ErrorsRepository) {}

  listErrors(params: {
    page?: number;
    limit?: number;
    platform?: string;
    email?: string;
    unknownFirst?: boolean;
  }) {
    return this._errorsRepository.listErrors(params);
  }

  listWorkspaceErrors(
    orgId: string,
    params: {
      page?: number;
      integrationId?: string;
      platform?: string;
      from?: string;
      to?: string;
    }
  ) {
    return this._errorsRepository.listWorkspaceErrors(orgId, params);
  }

  listWorkspacePlatforms(orgId: string) {
    return this._errorsRepository.listWorkspacePlatforms(orgId);
  }

  listPlatforms() {
    return this._errorsRepository.listPlatforms();
  }
}
