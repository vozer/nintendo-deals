import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const api = vi.hoisted(() => ({ fetchGameById: vi.fn(), fetchGamesByIds: vi.fn() }));
vi.mock('@/lib/nintendo-api', () => ({ ...api, MAX_LOOKUP_IDS: 500 }));

import { GET } from './route';

const request = (query: string) => new NextRequest(`https://nintendo-deals.test/api/game?${query}`);

beforeEach(() => {
  api.fetchGamesByIds.mockReset();
  api.fetchGamesByIds.mockResolvedValue([{ fs_id: '1' }]);
});

describe('game lookup API', () => {
  it('returns saved games for a list of IDs', async () => {
    const response = await GET(request('ids=1,2'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ games: [{ fs_id: '1' }] });
    expect(api.fetchGamesByIds).toHaveBeenCalledWith(['1', '2']);
  });

  it('rejects empty, malformed and oversized ID lists', async () => {
    const tooMany = Array.from({ length: 501 }, (_, index) => index + 1).join(',');
    for (const query of ['ids=', 'ids=1,abc', `ids=${tooMany}`]) {
      expect((await GET(request(query))).status).toBe(400);
    }
    expect(api.fetchGamesByIds).not.toHaveBeenCalled();
  });

  it('reports a Nintendo outage as a bad gateway', async () => {
    api.fetchGamesByIds.mockRejectedValue(new Error('synthetic outage'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect((await GET(request('ids=1'))).status).toBe(502);
  });
});
