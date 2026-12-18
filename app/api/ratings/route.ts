import { NextRequest, NextResponse } from 'next/server';
import { hasValidApiKey } from '@/lib/request-auth';
import { getRatings, saveRatings } from '@/lib/ratings-storage';
import { SnapshotConflictError } from '@/lib/blob-json';
import { isRatingsSnapshot } from '@/lib/snapshot-validation';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const ratings = await getRatings();
    return NextResponse.json(ratings, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch (error) {
    console.error('Failed to fetch ratings:', error);
    return NextResponse.json({}, { status: 500 });
  }
}

// PUT merges the sent entries into the stored map; entries it does not mention are kept.
export async function PUT(req: NextRequest) {
  if (!hasValidApiKey(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const updates: unknown = await req.json();
    if (!isRatingsSnapshot(updates)) {
      return NextResponse.json({ error: 'Invalid ratings snapshot' }, { status: 400 });
    }

    const written = await saveRatings(updates);
    return NextResponse.json({ saved: Object.keys(updates).length, written });
  } catch (error) {
    if (error instanceof SnapshotConflictError) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error('Failed to save ratings:', error);
    return NextResponse.json(
      { error: 'Failed to save ratings' },
      { status: 500 },
    );
  }
}
