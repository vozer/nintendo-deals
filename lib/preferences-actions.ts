import { updatePreferencesAtomically } from '@/lib/blob-storage';
import contentPolicy from '@/shared/content-policy.json';

export type PreferencesActionPayload = {
  action: 'hide' | 'unhide' | 'watch' | 'unwatch' | 'think' | 'unthink' | 'toggle_thinking';
  fs_id: string;
  title?: string;
  threshold?: 2 | 5 | 10;
};

const THRESHOLDS = new Set([2, 5, 10]);
const ACTIONS = new Set([
  'hide',
  'unhide',
  'watch',
  'unwatch',
  'think',
  'unthink',
  'toggle_thinking',
]);
const GAME_ID_PATTERN = /^\d+$/;

async function fetchTitleFromNintendo(fsId: string): Promise<string | null> {
  const params = new URLSearchParams({
    q: '*',
    fq: `type:GAME AND system_type:${contentPolicy.switchSystemPrefix}* AND -system_type:${contentPolicy.excludedSystemType} AND fs_id:${fsId}`,
    rows: '1',
    wt: 'json',
    fl: 'title,title_master_s',
  });

  try {
    const res = await fetch(`https://searching.nintendo-europe.com/es/select?${params}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;

    const data = await res.json();
    const doc = data?.response?.docs?.[0];
    if (!doc) return null;

    return doc.title_master_s || doc.title || null;
  } catch {
    return null;
  }
}

export function parsePreferencesAction(body: unknown): PreferencesActionPayload | null {
  if (!body || typeof body !== 'object') return null;
  const payload = body as Partial<PreferencesActionPayload>;

  if (typeof payload.action !== 'string' || !ACTIONS.has(payload.action)) return null;
  if (!payload.fs_id || typeof payload.fs_id !== 'string') return null;
  const fsId = payload.fs_id.trim();
  if (!GAME_ID_PATTERN.test(fsId)) return null;

  if (payload.action === 'watch') {
    if (typeof payload.threshold !== 'number' || !THRESHOLDS.has(payload.threshold)) return null;
  }

  return {
    action: payload.action as PreferencesActionPayload['action'],
    fs_id: fsId,
    title: typeof payload.title === 'string' ? payload.title : undefined,
    threshold: payload.threshold,
  };
}

export async function applyPreferencesAction(
  parsed: PreferencesActionPayload,
  telegramUpdateId?: string,
) {
  let changed = false;
  let titleLookup: Promise<string | null> | null = null;
  const result = await updatePreferencesAtomically(async (current) => {
    const next = {
      hiddenGames: [...current.hiddenGames],
      watchGames: { ...current.watchGames },
      thinkingAbout: [...current.thinkingAbout],
    };

    changed = false;
    switch (parsed.action) {
      case 'hide':
        if (!next.hiddenGames.includes(parsed.fs_id)) {
          next.hiddenGames.push(parsed.fs_id);
          changed = true;
        }
        break;
      case 'unhide': {
        const before = next.hiddenGames.length;
        next.hiddenGames = next.hiddenGames.filter((id) => id !== parsed.fs_id);
        changed = next.hiddenGames.length !== before;
        break;
      }
      case 'watch': {
        const threshold = parsed.threshold as 2 | 5 | 10;
        const existing = next.watchGames[parsed.fs_id];
        let title = parsed.title?.trim() || existing?.title || '';
        if (!title) {
          titleLookup ??= fetchTitleFromNintendo(parsed.fs_id);
          title = (await titleLookup) || parsed.fs_id;
        }
        if (!existing || existing.threshold !== threshold || existing.title !== title) {
          next.watchGames[parsed.fs_id] = { threshold, title };
          changed = true;
        }
        break;
      }
      case 'unwatch':
        if (next.watchGames[parsed.fs_id]) {
          delete next.watchGames[parsed.fs_id];
          changed = true;
        }
        break;
      case 'think':
        if (!next.thinkingAbout.includes(parsed.fs_id)) {
          next.thinkingAbout.push(parsed.fs_id);
          changed = true;
        }
        break;
      case 'unthink': {
        const before = next.thinkingAbout.length;
        next.thinkingAbout = next.thinkingAbout.filter((id) => id !== parsed.fs_id);
        changed = next.thinkingAbout.length !== before;
        break;
      }
      case 'toggle_thinking':
        if (next.thinkingAbout.includes(parsed.fs_id)) {
          next.thinkingAbout = next.thinkingAbout.filter((id) => id !== parsed.fs_id);
        } else {
          next.thinkingAbout.push(parsed.fs_id);
        }
        changed = true;
        break;
    }
    return next;
  }, telegramUpdateId);

  return {
    changed: result.duplicate ? false : changed,
    duplicate: result.duplicate,
    game: {
      fs_id: parsed.fs_id,
      hidden: result.preferences.hiddenGames.includes(parsed.fs_id),
      watch: result.preferences.watchGames[parsed.fs_id] || null,
      thinking: result.preferences.thinkingAbout.includes(parsed.fs_id),
    },
  };
}
