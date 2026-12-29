import {
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ContainerLogsService } from './container-logs.service';

const SELF = 'aaaaaaaaaaaa';
jest.mock('os', () => ({
  ...jest.requireActual('os'),
  hostname: () => 'aaaaaaaaaaaa',
}));

// The DTO module can pull in an ESM-only HTML sanitizer that this never uses.
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { sanitize: (value: string) => value, addHook: () => undefined },
}));

const PROXY = 'http://proxy:2375';
const TIME = '2026-12-29T12:00:00.000000000Z';
const container = (Id: string, name: string, project?: string) => ({
  Id,
  Names: [`/${name}`],
  Labels: project ? { 'com.docker.compose.project': project } : {},
});
const STACK = [
  container(`${SELF}123`, 'postiz', 'stack'),
  container('ccc', 'temporal', 'stack'),
  container('bbb', 'postiz-postgres', 'stack'),
  container('ddd', 'unrelated', 'other'),
  container('eee', 'by-hand'),
];

const frame = (text: string, stream = 1) => {
  const body = Buffer.from(`${TIME} ${text}\n`);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
};
const framed = (...lines: string[]) =>
  Buffer.concat(lines.map((line) => frame(line)));

describe('ContainerLogsService', () => {
  const service = new ContainerLogsService();
  const fetchMock = jest.fn();
  const originalFetch = global.fetch;
  const originalEnv = process.env;

  const dockerHas = (containers: object[], log: Buffer = Buffer.alloc(0)) =>
    fetchMock.mockImplementation(async (url: string) => {
      const list = url.startsWith(`${PROXY}/containers/json`);
      return new Response(list ? JSON.stringify(containers) : log);
    });
  const texts = async (query: Parameters<typeof service.getLog>[0]) =>
    (await service.getLog(query)).lines.map((line) => line.text);

  beforeEach(() => {
    process.env = { DOCKER_PROXY_URL: PROXY } as any;
    fetchMock.mockReset();
    global.fetch = fetchMock as any;
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  afterAll(() => {
    global.fetch = originalFetch;
    process.env = originalEnv;
  });

  describe('sources', () => {
    it('lists the Postiz processes and only the containers of its own stack', async () => {
      dockerHas(STACK);
      expect(await service.listSources()).toEqual([
        { key: 'postiz:backend', label: 'Backend' },
        { key: 'postiz:orchestrator', label: 'Orchestrator' },
        { key: 'postiz:frontend', label: 'Frontend' },
        { key: 'postiz:other', label: 'Postiz startup and other' },
        { key: 'postiz-postgres', label: 'postiz-postgres' },
        { key: 'temporal', label: 'temporal' },
      ]);
    });

    it('is empty and asks nothing when the proxy is not set up', async () => {
      delete process.env.DOCKER_PROXY_URL;
      expect(await service.listSources()).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ['is not in the list', STACK.slice(1)],
      [
        'has no compose project',
        [container(SELF, 'postiz'), ...STACK.slice(4)],
      ],
    ])('lists nothing when its own container %s', async (_case, containers) => {
      dockerHas(containers);
      await expect(service.listSources()).rejects.toThrow(
        ServiceUnavailableException
      );
    });

    it.each(['unrelated', 'by-hand', 'ddd', '../ddd', 'missing'])(
      'refuses %s without reading a log',
      async (source) => {
        dockerHas(STACK);
        await expect(service.getLog({ source })).rejects.toThrow(
          NotFoundException
        );
        expect(fetchMock).toHaveBeenCalledTimes(1);
      }
    );
  });

  describe('lines', () => {
    it('splits the Postiz log by process, newest first', async () => {
      dockerHas(
        STACK,
        framed(
          'Waiting for Temporal...',
          '1|orchestr | early',
          '0|backend  | one',
          '1|orchestrator  | two',
          '\u001b[31m0|backend  | \u001b[39m  at x.js',
          'PM2      | App [backend:0] online'
        )
      );
      expect(await texts({ source: 'postiz:backend' })).toEqual([
        '  at x.js',
        'one',
      ]);
      expect(await texts({ source: 'postiz:orchestrator' })).toEqual([
        'two',
        'early',
      ]);
      expect(await texts({ source: 'postiz:frontend' })).toEqual([]);
      expect(await texts({ source: 'postiz:other' })).toEqual([
        'PM2      | App [backend:0] online',
        'Waiting for Temporal...',
      ]);
    });

    it('reads both output streams, with their times', async () => {
      dockerHas(STACK, Buffer.concat([frame('out é'), frame('err', 2)]));
      expect(await service.getLog({ source: 'temporal' })).toEqual({
        lines: [
          { time: TIME, text: 'err' },
          { time: TIME, text: 'out é' },
        ],
      });
    });

    it('reads a container with a terminal, which sends plain text', async () => {
      dockerHas(
        STACK,
        Buffer.from(`${TIME} a\r\n${TIME} \u001b[1mb\u001b[0m\r\n`)
      );
      expect(await texts({ source: 'temporal' })).toEqual(['b', 'a']);
    });

    it('filters by errors and by search', async () => {
      dockerHas(STACK, framed('ok', 'TypeError: x', 'FATAL: Disk', 'disk ok'));
      expect(await texts({ source: 'temporal', errorsOnly: true })).toEqual([
        'FATAL: Disk',
        'TypeError: x',
      ]);
      expect(await texts({ source: 'temporal', search: 'DISK' })).toEqual([
        'disk ok',
        'FATAL: Disk',
      ]);
    });

    it('returns the newest 500', async () => {
      dockerHas(
        STACK,
        framed(...Array.from({ length: 600 }, (_, i) => `${i}`))
      );
      const lines = await texts({ source: 'temporal' });
      expect(lines).toHaveLength(500);
      expect([lines[0], lines[499]]).toEqual(['599', '100']);
    });
  });

  describe('secrets', () => {
    it('hides the values Postiz runs with', async () => {
      process.env.X_API_SECRET = 'plain-value-1';
      process.env.APPLE_PRIVATE_KEY = 'firstline\\nsecondline';
      process.env.DATABASE_URL = 'postgresql://u:p%40ssword9@db:5432/x';
      process.env.SHORT_KEY = 'true';
      dockerHas(
        STACK,
        framed('a plain-value-1 b', 'secondline', 'p@ssword9 true', 'db:5432')
      );
      expect(await texts({ source: 'temporal' })).toEqual([
        'db:5432',
        '[hidden] true',
        '[hidden]',
        'a [hidden] b',
      ]);
    });

    it.each([
      ['Authorization: Bearer abc.def-123', 'Authorization: Bearer [hidden]'],
      ['jwt eyJhbGci.eyJpZCI6.c2ln end', 'jwt [hidden] end'],
      ['redis://user:pw@host:6379', 'redis://user:[hidden]@host:6379'],
      ['GET /x?access_token=abc&y=1', 'GET /x?access_token=[hidden]&y=1'],
      ['{"client_secret":"abc","a":1}', '{"client_secret":"[hidden]","a":1}'],
      ['{\\"token\\":\\"abc\\"}', '{\\"token\\":\\"[hidden]\\"}'],
      ["apiKey: 'abc'", "apiKey: '[hidden]'"],
      ['password="my, pass" x', 'password="[hidden]" x'],
      ['{"password":"a,b \\"c","d":1}', '{"password":"[hidden]","d":1}'],
      ['Invalid token: expired', 'Invalid token: expired'],
      ['http://localhost:3000/a', 'http://localhost:3000/a'],
    ])('%s', async (line, expected) => {
      dockerHas(STACK, framed(line));
      expect(await texts({ source: 'temporal' })).toEqual([expected]);
    });

    it('cannot be confirmed by searching for them', async () => {
      process.env.JWT_SECRET = 'very-secret-value';
      dockerHas(STACK, framed('x very-secret-value'));
      expect(
        await texts({ source: 'temporal', search: 'very-secret' })
      ).toEqual([]);
    });
  });

  it.each([
    ['cannot be reached', () => Promise.reject(new Error(`connect ${PROXY}`))],
    ['refuses', () => Promise.resolve(new Response('no', { status: 403 }))],
  ])('says so, without the address, when Docker %s', async (_case, answer) => {
    fetchMock.mockImplementation(answer);
    await expect(service.listSources()).rejects.toThrow(
      new ServiceUnavailableException('Container logs are unavailable')
    );
  });

  it('says so when Docker never answers', async () => {
    jest.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    fetchMock.mockImplementation(
      (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          if (signal.aborted) {
            reject(signal.reason);
          }
        })
    );
    await expect(service.listSources()).rejects.toThrow(
      ServiceUnavailableException
    );
  });
});
