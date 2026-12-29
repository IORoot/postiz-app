import {
  buildContainerLogQuery,
  buildErrorLogQuery,
  errorLogPostStatus,
  formatErrorLogBody,
} from './error-log.utils';

describe('buildErrorLogQuery', () => {
  it('sends only the page when no filter is set', () => {
    expect(buildErrorLogQuery({ page: 0 })).toBe('page=0');
  });

  it('adds channel, platform and the date range when set', () => {
    expect(
      buildErrorLogQuery({
        page: 2,
        integrationId: 'int-1',
        platform: 'x',
        from: '2026-11-01',
        to: '2026-11-30',
      })
    ).toBe(
      'page=2&integrationId=int-1&platform=x&from=2026-11-01T00%3A00%3A00.000Z&to=2026-11-30T23%3A59%3A59.999Z'
    );
  });

  it('drops empty filter values so the server default window applies', () => {
    expect(
      buildErrorLogQuery({
        page: 1,
        integrationId: '',
        platform: '',
        from: '',
        to: '',
      })
    ).toBe('page=1');
  });
});

describe('errorLogPostStatus', () => {
  it('reports a post that has since been published as resolved', () => {
    expect(
      errorLogPostStatus({ state: 'PUBLISHED', deletedAt: null })
    ).toEqual({ label: 'Resolved – now published', resolved: true });
  });

  it('labels a post that still has the error state', () => {
    expect(errorLogPostStatus({ state: 'ERROR', deletedAt: null })).toEqual({
      label: 'Error',
      resolved: false,
    });
  });

  it('labels queued and draft posts by their state', () => {
    expect(
      errorLogPostStatus({ state: 'QUEUE', deletedAt: null }).label
    ).toBe('Queued');
    expect(
      errorLogPostStatus({ state: 'DRAFT', deletedAt: null }).label
    ).toBe('Draft');
  });

  it('labels a deleted post as deleted, whatever its state', () => {
    expect(
      errorLogPostStatus({
        state: 'ERROR',
        deletedAt: '2026-11-02T10:00:00.000Z',
      }).label
    ).toBe('Deleted');
  });
});

describe('formatErrorLogBody', () => {
  it('pretty-prints a JSON body', () => {
    expect(formatErrorLogBody('{"code":190}')).toBe(
      '{\n  "code": 190\n}'
    );
  });

  it('returns a non-JSON body unchanged', () => {
    expect(formatErrorLogBody('plain text failure')).toBe(
      'plain text failure'
    );
  });
});

describe('buildContainerLogQuery', () => {
  it('sends only the source when no filter is set', () => {
    expect(
      buildContainerLogQuery({
        source: 'postiz:backend',
        errorsOnly: false,
        search: '',
      })
    ).toBe('source=postiz%3Abackend');
  });

  it('adds errors only and the search when set', () => {
    expect(
      buildContainerLogQuery({
        source: 'temporal',
        errorsOnly: true,
        search: 'a&b',
      })
    ).toBe('source=temporal&errorsOnly=true&search=a%26b');
  });
});
