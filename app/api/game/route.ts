import { NextRequest, NextResponse } from 'next/server';
import { fetchGameById, fetchGamesByIds, MAX_LOOKUP_IDS } from '@/lib/nintendo-api';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const rawIds = searchParams.get('ids');

  if (rawIds !== null) {
    const ids = rawIds.split(',').map((id) => id.trim()).filter(Boolean);
    if (!ids.length || ids.length > MAX_LOOKUP_IDS || !ids.every((id) => /^\d{1,20}$/.test(id))) {
      return NextResponse.json({ error: 'Invalid ids' }, { status: 400 });
    }
    try {
      return NextResponse.json({ games: await fetchGamesByIds(ids) });
    } catch (error) {
      console.error('Failed to fetch games by fs_id:', error);
      return NextResponse.json({ error: 'Failed to fetch games' }, { status: 502 });
    }
  }

  const fsId = searchParams.get('fs_id')?.trim() || '';

  if (!/^\d+$/.test(fsId)) {
    return NextResponse.json({ error: 'Invalid fs_id' }, { status: 400 });
  }

  try {
    const game = await fetchGameById(fsId);
    if (!game) {
      return NextResponse.json({ error: 'Game not found' }, { status: 404 });
    }
    return NextResponse.json({ game });
  } catch (error) {
    console.error('Failed to fetch game by fs_id:', error);
    return NextResponse.json({ error: 'Failed to fetch game' }, { status: 502 });
  }
}
