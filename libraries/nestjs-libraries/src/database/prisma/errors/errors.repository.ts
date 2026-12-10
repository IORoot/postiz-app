import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { Injectable } from '@nestjs/common';

const UNKNOWN_TOKEN = 'An unknown error occurred';
const WORKSPACE_PAGE_SIZE = 20;
const WORKSPACE_DEFAULT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

interface ListWorkspaceErrorsParams {
  page?: number;
  integrationId?: string;
  platform?: string;
  from?: string;
  to?: string;
}

interface ListErrorsParams {
  page?: number;
  limit?: number;
  platform?: string;
  email?: string;
  unknownFirst?: boolean;
}

@Injectable()
export class ErrorsRepository {
  constructor(private _errors: PrismaRepository<'errors'>) {}

  private buildWhere(params: ListErrorsParams) {
    const where: any = {};
    if (params.platform) {
      where.platform = params.platform;
    }
    if (params.email) {
      where.organization = {
        users: {
          some: {
            user: {
              email: { contains: params.email, mode: 'insensitive' },
            },
          },
        },
      };
    }
    return where;
  }

  private get include() {
    return {
      organization: {
        select: {
          id: true,
          name: true,
          users: {
            select: {
              user: { select: { id: true, email: true, name: true } },
            },
          },
        },
      },
      post: { select: { id: true, content: true } },
    } as const;
  }

  // Workspace error log: one organization's errors, with the post's current
  // state and channel. The channel's token is never selected.
  async listWorkspaceErrors(orgId: string, params: ListWorkspaceErrorsParams) {
    const page = Math.max(0, params.page || 0);
    const skip = page * WORKSPACE_PAGE_SIZE;
    // The 30 day floor applies only when no date range is given at all.
    const createdAt: { gte?: Date; lte?: Date } = {};
    if (params.from) {
      createdAt.gte = new Date(params.from);
    } else if (!params.to) {
      createdAt.gte = new Date(Date.now() - WORKSPACE_DEFAULT_WINDOW_MS);
    }
    if (params.to) {
      createdAt.lte = new Date(params.to);
    }
    const where: any = { organizationId: orgId, createdAt };
    if (params.platform) {
      where.platform = params.platform;
    }
    if (params.integrationId) {
      where.post = { integrationId: params.integrationId };
    }

    const [items, total] = await Promise.all([
      this._errors.model.errors.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: WORKSPACE_PAGE_SIZE,
        select: {
          id: true,
          message: true,
          platform: true,
          body: true,
          createdAt: true,
          post: {
            select: {
              id: true,
              state: true,
              publishDate: true,
              deletedAt: true,
              integration: {
                select: {
                  id: true,
                  name: true,
                  customName: true,
                  picture: true,
                  providerIdentifier: true,
                },
              },
            },
          },
        },
      }),
      this._errors.model.errors.count({ where }),
    ]);

    return {
      items,
      total,
      page,
      limit: WORKSPACE_PAGE_SIZE,
      hasMore: skip + items.length < total,
    };
  }

  // Platforms present in one workspace's error rows, including channels that
  // were since disconnected.
  async listWorkspacePlatforms(orgId: string) {
    const rows = await this._errors.model.errors.findMany({
      where: { organizationId: orgId },
      distinct: ['platform'],
      select: { platform: true },
      orderBy: { platform: 'asc' },
    });
    return rows.map((r) => r.platform);
  }

  async listPlatforms() {
    const rows = await this._errors.model.errors.findMany({
      distinct: ['platform'],
      select: { platform: true },
      orderBy: { platform: 'asc' },
    });
    return rows.map((r) => r.platform);
  }

  async listErrors(params: ListErrorsParams) {
    const page = Math.max(0, params.page || 0);
    const limit = Math.min(Math.max(1, params.limit || 20), 100);
    const skip = page * limit;
    const where = this.buildWhere(params);
    const include = this.include;

    if (!params.unknownFirst) {
      const [items, total] = await Promise.all([
        this._errors.model.errors.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
          include,
        }),
        this._errors.model.errors.count({ where }),
      ]);
      return {
        items,
        total,
        page,
        limit,
        hasMore: skip + items.length < total,
      };
    }

    const unknownWhere = { ...where, message: { contains: UNKNOWN_TOKEN } };
    const knownWhere = {
      ...where,
      NOT: { message: { contains: UNKNOWN_TOKEN } },
    };

    const [unknownTotal, knownTotal] = await Promise.all([
      this._errors.model.errors.count({ where: unknownWhere }),
      this._errors.model.errors.count({ where: knownWhere }),
    ]);

    let unknownItems: any[] = [];
    let knownItems: any[] = [];

    if (skip < unknownTotal) {
      const takeUnknown = Math.min(unknownTotal - skip, limit);
      unknownItems = await this._errors.model.errors.findMany({
        where: unknownWhere,
        orderBy: { createdAt: 'desc' },
        skip,
        take: takeUnknown,
        include,
      });
      const remaining = limit - unknownItems.length;
      if (remaining > 0) {
        knownItems = await this._errors.model.errors.findMany({
          where: knownWhere,
          orderBy: { createdAt: 'desc' },
          skip: 0,
          take: remaining,
          include,
        });
      }
    } else {
      knownItems = await this._errors.model.errors.findMany({
        where: knownWhere,
        orderBy: { createdAt: 'desc' },
        skip: skip - unknownTotal,
        take: limit,
        include,
      });
    }

    const items = [...unknownItems, ...knownItems];
    const total = unknownTotal + knownTotal;
    return {
      items,
      total,
      page,
      limit,
      hasMore: skip + items.length < total,
    };
  }
}
