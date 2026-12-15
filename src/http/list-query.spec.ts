import { DEFAULT_TAKE, parseListQuery } from './list-query';

describe('parseListQuery', () => {
  it('reads every filter', () => {
    expect(
      parseListQuery({
        type: 'request',
        search: 'orders',
        status: '4xx',
        method: 'post',
        area: 'admin',
        platform: 'ios',
        actor: 'user:b9e1-77',
        minDuration: '300',
        minQueries: '20',
        batch: '00000000-0000-4000-8000-000000000001',
        sort: 'slowest',
        page: '2',
        take: '10',
      }),
    ).toEqual({
      query: {
        type: 'request',
        search: 'orders',
        status: '4xx',
        method: 'POST',
        area: 'admin',
        platform: 'ios',
        actorType: 'user',
        actorId: 'b9e1-77',
        minDuration: 300,
        minQueries: 20,
        batchId: '00000000-0000-4000-8000-000000000001',
        sort: 'slowest',
        page: 2,
        take: 10,
      },
    });
  });

  it('defaults to the newest first page, and ignores empty values', () => {
    expect(
      parseListQuery({ search: '', type: ['query', 'log'] }).query,
    ).toMatchObject({
      type: 'query',
      search: undefined,
      sort: 'newest',
      page: 1,
      take: DEFAULT_TAKE,
    });
  });

  it('says what is wrong with each filter it cannot read', () => {
    const { query, errors } = parseListQuery({
      type: 'nope',
      status: '600',
      method: 'BREW',
      sort: 'random',
      actor: 'nobody',
      batch: 'x',
      search: 'x'.repeat(192),
      area: 'x'.repeat(51),
      minDuration: '-1',
      take: '101',
      page: '1.5',
    });
    expect(query).toBeUndefined();
    expect(Object.keys(errors!).sort()).toEqual([
      'actor',
      'area',
      'batch',
      'method',
      'minDuration',
      'page',
      'search',
      'sort',
      'status',
      'take',
      'type',
    ]);
  });
});
