import { PostsService } from './posts.service';

// these pull in Prisma enums or ESM-only dependencies Jest can't load
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({}) },
}));
jest.mock('./posts.repository', () => ({ PostsRepository: class {} }));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/pipelines/pipeline.repository',
  () => ({ PipelineRepository: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/integrations/integration.manager',
  () => ({ IntegrationManager: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/media/media.service',
  () => ({ MediaService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/short-linking/short.link.service', () => ({
  ShortLinkService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/openai/openai.service', () => ({
  OpenaiService: class {},
}));
jest.mock(
  '@gitroom/nestjs-libraries/integrations/refresh.integration.service',
  () => ({ RefreshIntegrationService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {},
}));
jest.mock('@gitroom/helpers/utils/sanitize.post.content', () => ({}));

const ORG = 'org-1';

// One published card holding the given posts, behind the repository's rule:
// it goes once none of its posts is live
const setup = (groups: string[]) => {
  const card = { status: 'PUBLISHED' };
  const posts = groups.map((group) => ({ id: `post-${group}`, group, live: true }));
  const pipelineRepository = {
    removeQueueItemByGroup: jest.fn().mockResolvedValue(undefined),
    removeEmptyPublishedQueueItemByGroup: jest.fn(
      async (_org: string, group: string) => {
        if (
          posts.some((post) => post.group === group) &&
          posts.every((post) => !post.live)
        ) {
          card.status = 'REMOVED';
        }
      }
    ),
  };
  const postRepository = {
    getPostsByIds: jest.fn(async () => posts),
    deletePost: jest.fn(async (_org: string, group: string) => {
      const deleted = posts.filter((post) => post.group === group);
      deleted.forEach((post) => (post.live = false));
      return deleted[0];
    }),
  };
  const temporal = { client: { getRawClient: (): undefined => undefined } };
  const none = {} as any;
  return {
    card,
    service: new PostsService(
      postRepository as any,
      none,
      none,
      none,
      none,
      none,
      temporal as any,
      none,
      pipelineRepository as any
    ),
  };
};

describe('PostsService deleting the posts of a published card', () => {
  it('removes the card once its posts are deleted', async () => {
    const { service, card } = setup(['g1']);
    await service.deletePost(ORG, 'g1');
    expect(card.status).toBe('REMOVED');
  });

  it('keeps a card that still has a live post', async () => {
    const { service, card } = setup(['g1', 'g2']);
    await service.deletePost(ORG, 'g1');
    expect(card.status).toBe('PUBLISHED');
  });

  it('removes the card on a bulk delete', async () => {
    const { service, card } = setup(['g1', 'g2']);
    await service.bulkDeletePosts(ORG, ['post-g1', 'post-g2']);
    expect(card.status).toBe('REMOVED');
  });
});
