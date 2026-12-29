import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { curatedPostError } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.repository';
import { Prisma } from '@prisma/client';
import dayjs from 'dayjs';

const statusPostSelect = {
  id: true,
  content: true,
  publishDate: true,
  integration: {
    select: {
      name: true,
      customName: true,
      providerIdentifier: true,
      disabled: true,
      refreshNeeded: true,
    },
  },
} satisfies Prisma.PostSelect;

const topLevelPosts = (org: string) => ({
  organizationId: org,
  parentPostId: null as string | null,
  deletedAt: null as Date | null,
  integration: { deletedAt: null as Date | null },
});

@Injectable()
export class SystemStatusRepository {
  constructor(
    private _integration: PrismaRepository<'integration'>,
    private _post: PrismaRepository<'post'>
  ) {}

  // Every workspace when no org is given
  async getConnectedProviders(org?: string) {
    const integrations = await this._integration.model.integration.findMany({
      where: {
        ...(org ? { organizationId: org } : {}),
        deletedAt: null,
        disabled: false,
        inBetweenSteps: false,
      },
      distinct: ['providerIdentifier'],
      select: { providerIdentifier: true },
    });
    return integrations.map((p) => p.providerIdentifier);
  }

  getLastPublishedPost(org: string) {
    return this._post.model.post.findFirst({
      where: {
        ...topLevelPosts(org),
        state: 'PUBLISHED',
        publishDate: { lte: new Date() },
      },
      orderBy: { publishDate: 'desc' },
      select: statusPostSelect,
    });
  }

  getNextScheduledPost(org: string) {
    return this._post.model.post.findFirst({
      where: {
        ...topLevelPosts(org),
        state: 'QUEUE',
        publishDate: { gte: new Date() },
      },
      orderBy: { publishDate: 'asc' },
      select: statusPostSelect,
    });
  }

  getPost(org: string, id: string) {
    return this._post.model.post.findFirst({
      where: { id, organizationId: org, deletedAt: null },
      select: statusPostSelect,
    });
  }

  async getFailedPosts(org: string) {
    const posts = await this._post.model.post.findMany({
      where: {
        ...topLevelPosts(org),
        state: 'ERROR',
        publishDate: { gte: dayjs().subtract(7, 'day').toDate() },
      },
      orderBy: { publishDate: 'desc' },
      take: 5,
      select: { ...statusPostSelect, error: true },
    });
    return posts.map((post) => ({
      ...post,
      error: curatedPostError(post.error),
    }));
  }

  // The missed-post check looks back 2 days too, older posts are never retried
  getOverduePosts(org: string) {
    return this._post.model.post.findMany({
      where: {
        ...topLevelPosts(org),
        state: 'QUEUE',
        intervalInDays: null,
        publishDate: {
          gte: dayjs().subtract(2, 'day').toDate(),
          lt: dayjs().subtract(15, 'minute').toDate(),
        },
      },
      orderBy: { publishDate: 'desc' },
      select: statusPostSelect,
    });
  }
}
