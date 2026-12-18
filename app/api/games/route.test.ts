import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const fetchDeals = vi.hoisted(() => vi.fn());
vi.mock('@/lib/nintendo-api', () => ({ fetchDeals }));

import { GET } from './route';

function request(query: string) {
  return new NextRequest(`https://nintendo-deals.test/api/games?${query}`);
}

beforeEach(() => {
  fetchDeals.mockReset();
  fetchDeals.mockResolvedValue({ games: [], total: 0 });
});

describe('games API paging parameters', () => {
  it('falls back to defaults when paging values are not numbers', async () => {
    const response = await GET(request('start=abc&rows=lots'));

    expect(response.status).toBe(200);
    expect(fetchDeals).toHaveBeenCalledWith(expect.objectContaining({ start: 0, rows: 48 }));
  });

  it('clamps and truncates out-of-range paging values', async () => {
    await GET(request('start=-5&rows=99999.7'));
    expect(fetchDeals).toHaveBeenLastCalledWith(expect.objectContaining({ start: 0, rows: 3000 }));

    await GET(request('start=96.9&rows=0'));
    expect(fetchDeals).toHaveBeenLastCalledWith(expect.objectContaining({ start: 96, rows: 1 }));
  });

  it('reports an upstream failure as a bad gateway', async () => {
    fetchDeals.mockRejectedValue(new Error('synthetic Nintendo outage'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await GET(request('rows=48'));

    expect(response.status).toBe(502);
  });
});
