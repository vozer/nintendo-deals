'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { NintendoGame, Preferences, SortOption, RatingsMap, MediaMap, SteamRatingsMap, CuratedSources, OfferEndDatesSnapshot } from '@/lib/types';
import { classifyGame, hasBlockedSteamTags, isHomepageDeal } from '@/lib/filters';
import { currentOfferEndDate } from '@/lib/offer-end-dates';
import { bayesianScore, computeGlobalMean, CONFIDENT_THRESHOLD, computeShovelwareScore, SHOVELWARE_THRESHOLD } from '@/lib/sort-utils';
import GameCard from './GameCard';
import GameDetailModal from './GameDetailModal';
import { PreferenceFeedback } from './GamePreferenceActions';
import SearchBar from './SearchBar';
import SortSelect from './SortSelect';

type ViewTab = 'deals' | 'collections' | 'sports' | 'thinking' | 'hidden' | 'watched' | 'low_confidence' | 'shovelware';
type CurationKind = 'nintendolife' | 'ntdeals' | null;
type SavedTab = 'thinking' | 'hidden' | 'watched';
type SavedLookupState = { loading: boolean; error: boolean; missing: Set<string> };

const SAVED_LOOKUP_CHUNK = 500;
const isSavedTab = (tab: ViewTab): tab is SavedTab => tab === 'thinking' || tab === 'hidden' || tab === 'watched';

function savedIdsFor(tab: SavedTab, prefs: Preferences): string[] {
  const ids = tab === 'thinking' ? prefs.thinkingAbout ?? [] : tab === 'hidden' ? prefs.hiddenGames : Object.keys(prefs.watchGames);
  return [...ids].reverse();
}

const DEFAULT_PREFS: Preferences = { hiddenGames: [], watchGames: {}, thinkingAbout: [] };
const EMPTY_CURATED: CuratedSources = { nintendolife: {}, ntdeals: {} };
const EMPTY_OFFER_ENDS: OfferEndDatesSnapshot = { checked_at: null, records: {} };

interface DealsClientProps {
  initialGameId?: string;
}

type PreferenceActionRequest =
  | { action: 'hide' | 'unhide' | 'unwatch' | 'toggle_thinking'; fs_id: string }
  | { action: 'watch'; fs_id: string; threshold: 2 | 5 | 10; title?: string };

type PreferenceActionGameState = {
  fs_id: string;
  hidden: boolean;
  watch: { threshold: 2 | 5 | 10; title: string } | null;
  thinking?: boolean;
};

export default function DealsClient({ initialGameId }: DealsClientProps) {
  const router = useRouter();
  const [allGames, setAllGames] = useState<NintendoGame[]>([]);
  const [allTotal, setAllTotal] = useState(0);
  const [collectionGames, setCollectionGames] = useState<NintendoGame[]>([]);
  const [collectionTotal, setCollectionTotal] = useState(0);
  const [sportsGames, setSportsGames] = useState<NintendoGame[]>([]);
  const [sportsTotal, setSportsTotal] = useState(0);
  const [preferences, setPreferences] = useState<Preferences>(DEFAULT_PREFS);
  const [ratings, setRatings] = useState<RatingsMap>({});
  const [media, setMedia] = useState<MediaMap>({});
  const [steamRatings, setSteamRatings] = useState<SteamRatingsMap>({});
  const [curatedSources, setCuratedSources] = useState<CuratedSources>(EMPTY_CURATED);
  const [offerEndDates, setOfferEndDates] = useState<OfferEndDatesSnapshot>(EMPTY_OFFER_ENDS);
  const [detailGame, setDetailGame] = useState<NintendoGame | null>(null);
  const [sort, setSort] = useState<SortOption>('value');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState<ViewTab>('deals');
  const [collectionsLoaded, setCollectionsLoaded] = useState(false);
  const [sportsLoaded, setSportsLoaded] = useState(false);
  const [visibleCount, setVisibleCount] = useState(48);
  const [excludedTags, setExcludedTags] = useState<Set<string>>(new Set());
  const [showTagFilter, setShowTagFilter] = useState(false);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const deepLinkHandledRef = useRef(false);
  const deepLinkLookupStartedRef = useRef(false);
  const [savedGames, setSavedGames] = useState<Record<string, NintendoGame>>({});
  const [savedLookup, setSavedLookup] = useState<SavedLookupState>({ loading: false, error: false, missing: new Set() });
  const requestedSavedIdsRef = useRef(new Set<string>());
  const [preferenceFeedback, setPreferenceFeedback] = useState<Record<string, PreferenceFeedback>>({});
  const failedActionsRef = useRef<Record<string, { payload: PreferenceActionRequest; thinkingTarget: boolean }>>({});
  const pendingActionsRef = useRef(new Set<string>());
  const preferenceActionQueueRef = useRef<Promise<void>>(Promise.resolve());
  // A newer request supersedes older ones so slow responses cannot overwrite fresher results.
  const requestSeqRef = useRef({ main: 0, collections: 0, sports: 0 });

  const isSearch = search.trim().length > 0;
  const isClientSort = (sort === 'rating' || sort === 'value') && !isSearch;

  const fetchMainGames = useCallback(async (start = 0, append = false) => {
    const requestId = ++requestSeqRef.current.main;
    const isCurrent = () => requestId === requestSeqRef.current.main;
    if (!append) setLoading(true);
    else setLoadingMore(true);

    try {
      const serverSort = isClientSort ? 'popularity' : sort;
      const rows = isSearch ? '100' : (isClientSort && !append ? '3000' : '48');
      const params = new URLSearchParams({ sort: serverSort, rows, start: String(start) });
      if (search) params.set('search', search);
      const res = await fetch(`/api/games?${params}`);
      if (!res.ok) throw new Error('Failed to fetch');
      const data = await res.json();
      if (!isCurrent()) return;

      if (append) {
        setAllGames((prev) => [...prev, ...data.games]);
      } else {
        setAllGames(data.games);
      }
      setAllTotal(data.total);
      setError('');
    } catch {
      if (isCurrent()) setError('Failed to load games from Nintendo. Try refreshing.');
    } finally {
      if (isCurrent()) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [sort, search, isClientSort, isSearch]);

  const fetchCollections = useCallback(async (start = 0, append = false) => {
    try {
      const serverSort = sort === 'rating' || sort === 'value' ? 'popularity' : sort;
      const params = new URLSearchParams({ sort: serverSort, rows: '48', start: String(start), tab: 'collections' });
      if (search) params.set('search', search);
      const requestId = ++requestSeqRef.current.collections;
      const res = await fetch(`/api/games?${params}`);
      if (!res.ok) return;
      const data = await res.json();
      if (requestId !== requestSeqRef.current.collections) return;
      if (append) {
        setCollectionGames((prev) => [...prev, ...data.games]);
      } else {
        setCollectionGames(data.games);
      }
      setCollectionTotal(data.total);
      setCollectionsLoaded(true);
    } catch {
      // silent
    }
  }, [sort, search]);

  const fetchSports = useCallback(async (start = 0, append = false) => {
    try {
      const serverSort = sort === 'rating' || sort === 'value' ? 'popularity' : sort;
      const params = new URLSearchParams({ sort: serverSort, rows: '48', start: String(start), tab: 'sports' });
      if (search) params.set('search', search);
      const requestId = ++requestSeqRef.current.sports;
      const res = await fetch(`/api/games?${params}`);
      if (!res.ok) return;
      const data = await res.json();
      if (requestId !== requestSeqRef.current.sports) return;
      if (append) {
        setSportsGames((prev) => [...prev, ...data.games]);
      } else {
        setSportsGames(data.games);
      }
      setSportsTotal(data.total);
      setSportsLoaded(true);
    } catch {
      // silent
    }
  }, [sort, search]);

  const fetchPreferences = useCallback(async () => {
    try {
      const res = await fetch('/api/preferences', { signal: AbortSignal.timeout(15_000) });
      if (res.ok) {
        const data = await res.json();
        if (!Array.isArray(data.hiddenGames) || !Array.isArray(data.thinkingAbout) || !data.watchGames || typeof data.watchGames !== 'object' || Array.isArray(data.watchGames)) return null;
        setPreferences(data);
        return data as Preferences;
      }
    } catch {
      // continue without preferences
    }
    return null;
  }, []);

  const fetchRatings = useCallback(async () => {
    try {
      const res = await fetch('/api/ratings');
      if (res.ok) {
        const data = await res.json();
        setRatings(data);
      }
    } catch {
      // continue without ratings
    }
  }, []);

  const fetchMedia = useCallback(async () => {
    try {
      const res = await fetch('/api/media');
      if (res.ok) {
        const data = await res.json();
        setMedia(data);
      }
    } catch {
      // continue without media
    }
  }, []);

  const fetchSteam = useCallback(async () => {
    try {
      const res = await fetch('/api/steam');
      if (res.ok) {
        const data = await res.json();
        setSteamRatings(data);
      }
    } catch {
      // continue
    }
  }, []);

  const fetchCurated = useCallback(async () => {
    try {
      const res = await fetch('/api/curated');
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data === 'object') {
          setCuratedSources({
            nintendolife: data.nintendolife && typeof data.nintendolife === 'object' ? data.nintendolife : {},
            ntdeals: data.ntdeals && typeof data.ntdeals === 'object' ? data.ntdeals : {},
          });
        }
      }
    } catch {
      // continue
    }
  }, []);

  const fetchOfferEndDates = useCallback(async () => {
    try {
      const res = await fetch('/api/offer-end-dates', { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || typeof data.checked_at !== 'string' || !data.records || typeof data.records !== 'object' || Array.isArray(data.records)) return;
      setOfferEndDates({ checked_at: data.checked_at, records: data.records });
    } catch {
      // Offer end dates are optional and must never block catalog browsing.
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchMainGames();
      void fetchPreferences();
      void fetchRatings();
      void fetchMedia();
      void fetchSteam();
      void fetchCurated();
      void fetchOfferEndDates();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [fetchMainGames, fetchPreferences, fetchRatings, fetchMedia, fetchSteam, fetchCurated, fetchOfferEndDates]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (activeTab === 'collections' && !collectionsLoaded) void fetchCollections();
      if (activeTab === 'sports' && !sportsLoaded) void fetchSports();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [activeTab, collectionsLoaded, sportsLoaded, fetchCollections, fetchSports]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (collectionsLoaded) void fetchCollections();
      if (sportsLoaded) void fetchSports();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [sort, search, collectionsLoaded, sportsLoaded, fetchCollections, fetchSports]);

  useEffect(() => {
    if (!initialGameId || deepLinkHandledRef.current) return;
    if (detailGame) {
      deepLinkHandledRef.current = true;
      return;
    }

    const deepLinkGame =
      allGames.find((g) => g.fs_id === initialGameId) ||
      collectionGames.find((g) => g.fs_id === initialGameId) ||
      sportsGames.find((g) => g.fs_id === initialGameId);

    if (deepLinkGame) {
      const frame = window.requestAnimationFrame(() => {
        setDetailGame(deepLinkGame);
        deepLinkHandledRef.current = true;
      });
      return () => window.cancelAnimationFrame(frame);
    }

    if (loading || deepLinkLookupStartedRef.current) return;

    deepLinkLookupStartedRef.current = true;
    void (async () => {
      try {
        const res = await fetch(`/api/game?fs_id=${encodeURIComponent(initialGameId)}`);
        if (!res.ok) return;
        const data = await res.json();
        if (data?.game?.fs_id) {
          setDetailGame(data.game as NintendoGame);
        }
      } catch {
        // Ignore deep-link lookup failures.
      } finally {
        deepLinkHandledRef.current = true;
      }
    })();
  }, [initialGameId, detailGame, allGames, collectionGames, sportsGames, loading]);

  const gameIndex = useMemo(() => {
    const index = new Map<string, NintendoGame>();
    for (const game of [...Object.values(savedGames), ...sportsGames, ...collectionGames, ...allGames]) index.set(game.fs_id, game);
    return index;
  }, [savedGames, sportsGames, collectionGames, allGames]);

  // Personal lists include games outside the loaded deal pages, such as watched games above the deal price cap.
  const loadSavedGames = useCallback(async (ids: string[]) => {
    ids.forEach((id) => requestedSavedIdsRef.current.add(id));
    setSavedLookup((prev) => ({ ...prev, loading: true, error: false }));
    try {
      const found: NintendoGame[] = [];
      for (let start = 0; start < ids.length; start += SAVED_LOOKUP_CHUNK) {
        const chunk = ids.slice(start, start + SAVED_LOOKUP_CHUNK);
        const res = await fetch(`/api/game?ids=${chunk.join(',')}`, { signal: AbortSignal.timeout(30_000) });
        if (!res.ok) throw new Error('Saved game lookup failed');
        const data = await res.json();
        if (!Array.isArray(data?.games)) throw new Error('Invalid saved game lookup');
        found.push(...data.games);
      }
      const foundIds = new Set(found.map((game) => game.fs_id));
      setSavedGames((prev) => ({ ...prev, ...Object.fromEntries(found.map((game) => [game.fs_id, game])) }));
      setSavedLookup((prev) => ({ loading: false, error: false,
        missing: new Set([...prev.missing, ...ids.filter((id) => !foundIds.has(id))]) }));
    } catch {
      ids.forEach((id) => requestedSavedIdsRef.current.delete(id));
      setSavedLookup((prev) => ({ ...prev, loading: false, error: true }));
    }
  }, []);

  const retrySavedLookup = () => setSavedLookup((prev) => ({ ...prev, error: false }));

  useEffect(() => {
    if (!isSavedTab(activeTab) || savedLookup.loading || savedLookup.error) return;
    const missing = savedIdsFor(activeTab, preferences)
      .filter((id) => !gameIndex.has(id) && !requestedSavedIdsRef.current.has(id));
    if (!missing.length) return;
    const timer = window.setTimeout(() => { void loadSavedGames(missing); }, 0);
    return () => window.clearTimeout(timer);
  }, [activeTab, preferences, gameIndex, savedLookup.loading, savedLookup.error, loadSavedGames]);

  function handleSearchChange(value: string) {
    setSearch(value);
    setVisibleCount(48);
  }

  function handleSortChange(value: SortOption) {
    setSort(value);
    setVisibleCount(48);
  }

  function handleTabChange(value: ViewTab) {
    setActiveTab(value);
    setVisibleCount(48);
  }

  // Infinite scroll
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0].isIntersecting || loadingMore || loading) return;

        if (isClientSort && (activeTab === 'deals' || activeTab === 'low_confidence' || activeTab === 'shovelware')) {
          setVisibleCount((prev) => prev + 48);
          return;
        }

        const canFetchMore =
          (activeTab === 'deals' && allGames.length < allTotal) ||
          (activeTab === 'collections' && collectionGames.length < collectionTotal) ||
          (activeTab === 'sports' && sportsGames.length < sportsTotal) ||
          (activeTab === 'low_confidence' && allGames.length < allTotal) ||
          (activeTab === 'shovelware' && allGames.length < allTotal);
        if (!canFetchMore) return;

        if (activeTab === 'collections') fetchCollections(collectionGames.length, true);
        else if (activeTab === 'sports') fetchSports(sportsGames.length, true);
        else fetchMainGames(allGames.length, true);
      },
      { rootMargin: '400px' },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    activeTab, loadingMore, loading, isClientSort,
    allGames.length, allTotal,
    collectionGames.length, collectionTotal,
    sportsGames.length, sportsTotal,
    fetchMainGames, fetchCollections, fetchSports,
  ]);

  function applyActionResult(prev: Preferences, game: PreferenceActionGameState): Preferences {
    const hiddenGames = game.hidden
      ? (prev.hiddenGames.includes(game.fs_id) ? prev.hiddenGames : [...prev.hiddenGames, game.fs_id])
      : prev.hiddenGames.filter((id) => id !== game.fs_id);

    const watchGames = { ...prev.watchGames };
    if (game.watch) watchGames[game.fs_id] = game.watch;
    else delete watchGames[game.fs_id];

    let thinkingAbout = prev.thinkingAbout;
    if (typeof game.thinking === 'boolean') {
      thinkingAbout = game.thinking
        ? (prev.thinkingAbout.includes(game.fs_id) ? prev.thinkingAbout : [...prev.thinkingAbout, game.fs_id])
        : prev.thinkingAbout.filter((id) => id !== game.fs_id);
    }

    return {
      ...prev,
      hiddenGames,
      watchGames,
      thinkingAbout,
    };
  }

  function sendPreferenceAction(payload: PreferenceActionRequest, thinkingTarget = !preferences.thinkingAbout.includes(payload.fs_id)) {
    if (pendingActionsRef.current.has(payload.fs_id)) return;
    pendingActionsRef.current.add(payload.fs_id);
    setPreferenceFeedback((prev) => ({ ...prev, [payload.fs_id]: { pending: true } }));
    const runAction = async () => {
      try {
        const res = await fetch('/api/preferences/actions', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error('Failed to save preference');
        const game = (await res.json())?.game as PreferenceActionGameState | undefined;
        if (!game || game.fs_id !== payload.fs_id || typeof game.hidden !== 'boolean' || !('watch' in game)) throw new Error('Invalid action response');
        setPreferences((prev) => applyActionResult(prev, game));
        delete failedActionsRef.current[payload.fs_id];
        setPreferenceFeedback((prev) => ({ ...prev, [payload.fs_id]: { message: 'Saved.' } }));
      } catch {
        const refreshed = await fetchPreferences();
        if (payload.action === 'toggle_thinking' && refreshed && refreshed.thinkingAbout.includes(payload.fs_id) === thinkingTarget) {
          delete failedActionsRef.current[payload.fs_id];
          setPreferenceFeedback((prev) => ({ ...prev, [payload.fs_id]: { message: 'Saved.' } }));
          return;
        }
        failedActionsRef.current[payload.fs_id] = { payload, thinkingTarget };
        setPreferenceFeedback((prev) => ({ ...prev, [payload.fs_id]: { error: true, message: 'Could not save. Please retry.' } }));
      } finally {
        pendingActionsRef.current.delete(payload.fs_id);
      }
    };
    preferenceActionQueueRef.current = preferenceActionQueueRef.current.catch(() => undefined).then(runAction);
  }

  function handleHide(gameId: string) { sendPreferenceAction({ action: 'hide', fs_id: gameId }); }
  function handleUnhide(gameId: string) { sendPreferenceAction({ action: 'unhide', fs_id: gameId }); }
  function handleWatch(gameId: string, threshold: 2 | 5 | 10, title: string) { sendPreferenceAction({ action: 'watch', fs_id: gameId, threshold, title }); }
  function handleUnwatch(gameId: string) { sendPreferenceAction({ action: 'unwatch', fs_id: gameId }); }
  function handleThink(gameId: string) { sendPreferenceAction({ action: 'toggle_thinking', fs_id: gameId }); }
  async function retryAction(gameId: string) {
    const failed = failedActionsRef.current[gameId];
    if (!failed) return;
    if (failed.payload.action === 'toggle_thinking') {
      const refreshed = await fetchPreferences();
      if (!refreshed) return;
      if (refreshed.thinkingAbout.includes(gameId) === failed.thinkingTarget) {
        delete failedActionsRef.current[gameId];
        setPreferenceFeedback((prev) => ({ ...prev, [gameId]: { message: 'Saved.' } }));
        return;
      }
    }
    sendPreferenceAction(failed.payload, failed.thinkingTarget);
  }

  async function handleLogout() {
    await fetch('/api/auth', { method: 'DELETE' });
    router.replace('/login');
  }

  const availableTags = useMemo(() => {
    const tagCounts = new Map<string, number>();
    for (const s of Object.values(steamRatings)) {
      for (const t of s.tags ?? []) {
        tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
      }
    }
    return [...tagCounts.entries()]
      .filter(([, c]) => c >= 5)
      .sort((a, b) => b[1] - a[1])
      .map(([tag, count]) => ({ tag, count }));
  }, [steamRatings]);

  function toggleTag(tag: string) {
    setExcludedTags(prev => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  }

  const hasExcludedTag = useCallback((tags?: string[]) => {
    if (!tags || excludedTags.size === 0) return false;
    return tags.some((tag) => excludedTags.has(tag));
  }, [excludedTags]);

  const getCurationKind = useCallback((fsId: string): CurationKind => {
    if (curatedSources.nintendolife[fsId]) return 'nintendolife';
    if (curatedSources.ntdeals[fsId]) return 'ntdeals';
    return null;
  }, [curatedSources]);

  const isNintendoLifeCurated = useCallback((fsId: string): boolean => {
    return getCurationKind(fsId) === 'nintendolife';
  }, [getCurationKind]);

  const isNtDealsPick = useCallback((fsId: string): boolean => {
    return getCurationKind(fsId) === 'ntdeals';
  }, [getCurationKind]);

  const dealsGames = useMemo(() => {
    if (isSearch) {
      return allGames.filter((game) => !preferences.hiddenGames.includes(game.fs_id));
    }

    return allGames.filter((game) => {
      const s = steamRatings[game.fs_id];
      return !hasExcludedTag(s?.tags)
        && isHomepageDeal(game, preferences, ratings[game.fs_id], s, isNintendoLifeCurated(game.fs_id));
    });
  }, [allGames, preferences, ratings, steamRatings, isSearch, hasExcludedTag, isNintendoLifeCurated]);

  const lowConfidenceGames = useMemo(() => {
    return allGames.filter((game) => {
      const cls = classifyGame(game);
      if (cls !== 'deals') return false;
      if (preferences.hiddenGames.includes(game.fs_id)) return false;
      if (preferences.thinkingAbout?.includes(game.fs_id)) return false;

      const s = steamRatings[game.fs_id];
      if (hasBlockedSteamTags(s?.tags)) return false;
      if (hasExcludedTag(s?.tags)) return false;

      if (isNintendoLifeCurated(game.fs_id)) return false;

      if (computeShovelwareScore(game, s) >= SHOVELWARE_THRESHOLD) return false;

      const r = ratings[game.fs_id];
      const totalVotes = (r?.rating_count ?? 0) + (s?.votes ?? 0);
      return totalVotes < CONFIDENT_THRESHOLD;
    });
  }, [allGames, preferences, ratings, steamRatings, hasExcludedTag, isNintendoLifeCurated]);

  const shovelwareGames = useMemo(() => {
    return allGames.filter((game) => {
      const cls = classifyGame(game);
      if (cls !== 'deals') return false;
      if (preferences.hiddenGames.includes(game.fs_id)) return false;

      const s = steamRatings[game.fs_id];
      if (hasBlockedSteamTags(s?.tags)) return false;

      return computeShovelwareScore(game, s) >= SHOVELWARE_THRESHOLD;
    });
  }, [allGames, preferences, steamRatings]);

  const hiddenCount = preferences.hiddenGames.length;
  const watchedCount = Object.keys(preferences.watchGames).length;
  const thinkingCount = preferences.thinkingAbout?.length || 0;

  const tabGames = useMemo((): NintendoGame[] => {
    switch (activeTab) {
      case 'deals':
        return dealsGames;
      case 'collections':
        return collectionGames.filter((g) => {
          if (preferences.hiddenGames.includes(g.fs_id)) return false;
          const w = preferences.watchGames[g.fs_id];
          if (w && g.price_discounted_f >= w.threshold) return false;
          return true;
        });
      case 'sports':
        return sportsGames.filter((g) => {
          if (preferences.hiddenGames.includes(g.fs_id)) return false;
          const w = preferences.watchGames[g.fs_id];
          if (w && g.price_discounted_f >= w.threshold) return false;
          return true;
        });
      case 'thinking':
      case 'hidden':
      case 'watched':
        return savedIdsFor(activeTab, preferences)
          .map((id) => gameIndex.get(id))
          .filter((game): game is NintendoGame => game !== undefined);
      case 'low_confidence':
        return lowConfidenceGames;
      case 'shovelware':
        return shovelwareGames;
      default:
        return [];
    }
  }, [activeTab, dealsGames, collectionGames, sportsGames, gameIndex, preferences, lowConfidenceGames, shovelwareGames]);

  const globalMean = useMemo(() => computeGlobalMean(ratings), [ratings]);

  const sortedGames = useMemo((): NintendoGame[] => {
    if (isSearch) return tabGames;
    if (!isClientSort) return tabGames;

    const curated = tabGames.filter((g) => isNintendoLifeCurated(g.fs_id));
    const nonCurated = tabGames.filter((g) => !isNintendoLifeCurated(g.fs_id));

    curated.sort((a, b) => (curatedSources.nintendolife[a.fs_id]?.rank ?? 999) - (curatedSources.nintendolife[b.fs_id]?.rank ?? 999));

    const maxPrice = 15;
    const scored = nonCurated.map((game) => {
      const r = ratings[game.fs_id];
      const s = steamRatings[game.fs_id];

      const rc = r?.rating_count ?? 0;
      let bs = bayesianScore(r?.total_rating, rc, globalMean);

      if (s) {
        const steamBs = bayesianScore(s.score_pct, s.votes, globalMean);
        if (bs >= 0 && steamBs >= 0) {
          bs = (bs + steamBs) / 2;
        } else if (steamBs >= 0) {
          bs = steamBs;
        }
      }

      const totalVotes = rc + (s?.votes ?? 0);
      const confident = totalVotes >= CONFIDENT_THRESHOLD && bs >= 0;

      const priceScore = (1 - (game.price_discounted_f ?? game.price_sorting_f ?? 0) / maxPrice) * 100;
      const val = bs >= 0 ? bs * 0.7 + priceScore * 0.3 : -1;
      return { game, bs, confident, val };
    });

    const tier1 = scored.filter((s) => s.confident);
    const tier2 = scored.filter((s) => !s.confident && s.bs >= 0);
    const tier3 = scored.filter((s) => s.bs < 0);

    const sortFn = sort === 'rating'
      ? (a: typeof scored[0], b: typeof scored[0]) => b.bs - a.bs
      : (a: typeof scored[0], b: typeof scored[0]) => b.val - a.val;

    tier1.sort(sortFn);
    tier2.sort(sortFn);
    tier3.sort((a, b) => (a.game.price_discounted_f ?? 999) - (b.game.price_discounted_f ?? 999));

    const sortedNonCurated = [...tier1, ...tier2, ...tier3].map((s) => s.game);
    return [...curated, ...sortedNonCurated];
  }, [tabGames, sort, ratings, steamRatings, globalMean, isClientSort, curatedSources, isSearch, isNintendoLifeCurated]);

  const clientSortedTab = isClientSort && !isSearch && (activeTab === 'deals' || activeTab === 'low_confidence' || activeTab === 'shovelware');
  const displayGames = clientSortedTab
    ? sortedGames.slice(0, visibleCount)
    : sortedGames;

  const canLoadMore = !isSearch &&
    (activeTab === 'deals' || activeTab === 'collections' || activeTab === 'sports' || activeTab === 'low_confidence' || activeTab === 'shovelware') &&
    (() => {
      if (clientSortedTab) return visibleCount < sortedGames.length;
      if (activeTab === 'collections') return collectionGames.length < collectionTotal;
      if (activeTab === 'sports') return sportsGames.length < sportsTotal;
      return allGames.length < allTotal;
    })();

  const TABS: { id: ViewTab; label: string; count?: number }[] = [
    { id: 'deals', label: 'Deals', count: dealsGames.length },
    { id: 'collections', label: 'Collections' },
    { id: 'sports', label: 'Sports' },
    { id: 'thinking', label: 'Thinking', count: thinkingCount },
    { id: 'hidden', label: 'Hidden', count: hiddenCount },
    { id: 'watched', label: 'Watched', count: watchedCount },
    { id: 'low_confidence', label: 'Few Reviews', count: lowConfidenceGames.length },
    { id: 'shovelware', label: 'Low Quality', count: shovelwareGames.length },
  ];

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      <header className="bg-[#E60012] px-4 sm:px-8 h-14 sm:h-16 flex items-center justify-between shrink-0">
        <h1 className="text-white font-bold text-lg sm:text-xl tracking-tight">Nintendo Deals</h1>
        <div className="flex items-center gap-3">
          <span className="bg-white/15 text-white text-xs font-semibold px-3 py-1 rounded-full">
            {isSearch
              ? `${dealsGames.length} results`
              : `${dealsGames.length.toLocaleString()} deals`}
          </span>
          <button data-browse-focus onClick={handleLogout} className="text-white/70 hover:text-white transition-colors" title="Logout" aria-label="Log out">
            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/></svg>
          </button>
        </div>
      </header>

      <div className="bg-white px-4 sm:px-8 py-3 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center border-b border-gray-100">
        <SearchBar value={search} onChange={handleSearchChange} />
        <SortSelect value={sort} onChange={handleSortChange} />
      </div>

      {activeTab === 'deals' && (
        <div className="bg-white px-4 sm:px-8 border-b border-gray-100">
          <button
            onClick={() => setShowTagFilter(!showTagFilter)}
            className="flex items-center gap-2 py-2 text-sm text-gray-500 hover:text-gray-700 transition-colors"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>
            Tag Filters
            {excludedTags.size > 0 && (
              <span className="text-xs bg-red-100 text-red-600 px-1.5 py-0.5 rounded-full">{excludedTags.size}</span>
            )}
            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`transition-transform ${showTagFilter ? 'rotate-180' : ''}`}><polyline points="6 9 12 15 18 9"/></svg>
          </button>
          {showTagFilter && (
            <div className="pb-3 space-y-2">
              <p className="text-xs text-gray-400">Click tags to exclude games with those tags from Deals</p>
              <div className="flex flex-wrap gap-1.5">
                {availableTags.slice(0, 60).map(({ tag, count }) => (
                  <button
                    key={tag}
                    onClick={() => toggleTag(tag)}
                    className={`text-xs px-2 py-1 rounded-full border transition-colors ${
                      excludedTags.has(tag)
                        ? 'bg-red-50 border-red-300 text-red-700 line-through'
                        : 'bg-gray-50 border-gray-200 text-gray-600 hover:border-gray-300'
                    }`}
                  >
                    {tag} <span className="text-gray-400">({count})</span>
                  </button>
                ))}
              </div>
              {excludedTags.size > 0 && (
                <button
                  onClick={() => setExcludedTags(new Set())}
                  className="text-xs text-red-500 hover:text-red-700 underline"
                >
                  Clear all tag filters
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {isSearch ? (
        <div className="bg-white px-4 sm:px-8 py-2 border-b border-gray-100">
          <p className="text-sm text-gray-500">
            Searching all Nintendo Switch games{allTotal > 0 ? ` — ${allTotal.toLocaleString()} found` : ''}
          </p>
        </div>
      ) : (
        <div className="bg-white px-4 sm:px-8 border-b border-gray-100 overflow-x-auto">
          <div className="flex gap-1 min-w-max">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                onClick={() => handleTabChange(tab.id)}
                className={`px-4 py-2.5 text-sm font-medium transition-colors relative whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'text-[#E60012]'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                {tab.label}
                {tab.count !== undefined && tab.count > 0 && (
                  <span className={`ml-1.5 text-xs px-1.5 py-0.5 rounded-full ${
                    activeTab === tab.id ? 'bg-red-100 text-[#E60012]' : 'bg-gray-100 text-gray-500'
                  }`}>
                    {tab.count}
                  </span>
                )}
                {activeTab === tab.id && (
                  <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#E60012]" />
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      <main className="flex-1 px-4 sm:px-8 py-6">
        {loading && activeTab === 'deals' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="bg-white rounded-2xl overflow-hidden animate-pulse">
                <div className="w-full aspect-video bg-gray-200" />
                <div className="p-4 space-y-3">
                  <div className="h-5 bg-gray-200 rounded w-3/4" />
                  <div className="h-3 bg-gray-100 rounded w-1/2" />
                  <div className="h-4 bg-gray-100 rounded w-full" />
                  <div className="h-6 bg-gray-200 rounded w-1/3" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="text-center py-20">
            <p className="text-red-500 text-sm">{error}</p>
            <button onClick={() => fetchMainGames()} className="mt-4 text-sm text-[#E60012] font-medium hover:underline">
              Try again
            </button>
          </div>
        ) : isSavedTab(activeTab) && savedLookup.error && displayGames.length === 0 ? (
          <div className="text-center py-20">
            <p className="text-red-500 text-sm">Could not load your saved games from Nintendo.</p>
            <button onClick={retrySavedLookup} className="mt-4 text-sm text-[#E60012] font-medium hover:underline">
              Try again
            </button>
          </div>
        ) : isSavedTab(activeTab) && savedLookup.loading && displayGames.length === 0 ? (
          <p role="status" className="text-center py-20 text-gray-400 text-sm">Loading your saved games...</p>
        ) : displayGames.length === 0 && !(isSavedTab(activeTab) && savedIdsFor(activeTab, preferences).length > 0) ? (
          <div className="text-center py-20">
            <p className="text-gray-400 text-sm">
              {activeTab === 'hidden' ? 'No hidden games yet.' :
               activeTab === 'watched' ? 'No watched games yet.' :
               activeTab === 'thinking' ? 'No games saved to think about yet.' :
               activeTab === 'collections' ? 'No collections on sale right now.' :
               activeTab === 'sports' ? 'No sports games on sale right now.' :
               activeTab === 'shovelware' ? 'No low-quality games detected.' :
               'No games match your filters.'}
            </p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {displayGames.map((game) => (
                <GameCard
                  key={game.fs_id}
                  game={game}
                  preferences={preferences}
                  rating={ratings[game.fs_id]}
                  steam={steamRatings[game.fs_id]}
                  media={media[game.fs_id]}
                  offerEndDate={currentOfferEndDate(game, offerEndDates)}
                  curationKind={
                    isNintendoLifeCurated(game.fs_id)
                      ? 'nintendolife'
                      : (isNtDealsPick(game.fs_id) ? 'ntdeals' : null)
                  }
                  globalMean={globalMean}
                  onHide={preferences.hiddenGames.includes(game.fs_id) ? handleUnhide : handleHide}
                  onWatch={handleWatch}
                  onUnwatch={handleUnwatch}
                  feedback={preferenceFeedback[game.fs_id]}
                  onRetry={() => retryAction(game.fs_id)}
                  onOpenDetail={setDetailGame}
                  onThink={handleThink}
                />
              ))}
            </div>

            {canLoadMore && (
              <div ref={sentinelRef} className="flex justify-center mt-8 py-4">
                {loadingMore && (
                  <div className="flex items-center gap-2 text-sm text-gray-400">
                    <div className="w-4 h-4 border-2 border-gray-300 border-t-[#E60012] rounded-full animate-spin" />
                    Loading more...
                  </div>
                )}
              </div>
            )}

            {isSavedTab(activeTab) && (() => {
              const ids = savedIdsFor(activeTab, preferences);
              const missing = ids.filter((id) => savedLookup.missing.has(id)).length;
              return (
                <div role="status" className="mt-6 space-y-1 text-sm text-gray-500">
                  {savedLookup.loading && <p>Loading more saved games...</p>}
                  {savedLookup.error && (
                    <p className="text-red-500">
                      Some saved games could not be loaded.{' '}
                      <button onClick={retrySavedLookup} className="text-[#E60012] font-medium hover:underline">Try again</button>
                    </p>
                  )}
                  {missing > 0 && <p>{missing} saved {missing === 1 ? 'game is' : 'games are'} no longer in the Nintendo catalog.</p>}
                </div>
              );
            })()}

            {activeTab === 'watched' && displayGames.length > 0 && (
              <div className="mt-6 p-4 bg-amber-50 rounded-xl">
                <p className="text-sm text-amber-700">
                  Games below are on your watch list. They&apos;re hidden from the Deals tab until their price drops below your threshold. Click the active threshold button to remove the watch.
                </p>
              </div>
            )}

            {activeTab === 'thinking' && displayGames.length > 0 && (
              <div className="mt-6 p-4 bg-blue-50 rounded-xl">
                <p className="text-sm text-blue-700">
                  Games you&apos;re considering. They&apos;re hidden from the Deals tab while bookmarked. Click the bookmark again to remove.
                </p>
              </div>
            )}

            {activeTab === 'shovelware' && displayGames.length > 0 && (
              <div className="mt-6 p-4 bg-orange-50 rounded-xl">
                <p className="text-sm text-orange-700">
                  Games detected as low-quality based on a composite score: low Steam reviews, few votes, shovelware publisher, educational/lifestyle category, and low price. These are hidden from the Deals tab.
                </p>
              </div>
            )}
          </>
        )}
      </main>

      {detailGame && (
        <GameDetailModal
          game={detailGame}
          preferences={preferences}
          onHide={preferences.hiddenGames.includes(detailGame.fs_id) ? handleUnhide : handleHide}
          onWatch={handleWatch}
          onUnwatch={handleUnwatch}
          onThink={handleThink}
          feedback={preferenceFeedback[detailGame.fs_id]}
          onRetry={() => retryAction(detailGame.fs_id)}
          rating={ratings[detailGame.fs_id]}
          steam={steamRatings[detailGame.fs_id]}
          media={media[detailGame.fs_id]}
          curatedEntries={[
            curatedSources.nintendolife[detailGame.fs_id],
            curatedSources.ntdeals[detailGame.fs_id],
          ].filter((entry) => entry !== undefined)}
          onClose={() => setDetailGame(null)}
        />
      )}
    </div>
  );
}
