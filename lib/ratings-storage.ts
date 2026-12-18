import { RatingsMap } from './types';
import { readPrivateJsonMap, updatePrivateJsonMap } from './blob-json';

const RATINGS_KEY = 'ratings.json';

function getToken(): string | undefined {
  return process.env.BLOB_READ_WRITE_TOKEN || process.env.nintendo_READ_WRITE_TOKEN;
}

export async function getRatings(): Promise<RatingsMap> {
  return readPrivateJsonMap<RatingsMap>(RATINGS_KEY, getToken());
}

export async function saveRatings(updates: RatingsMap): Promise<boolean> {
  return updatePrivateJsonMap(RATINGS_KEY, updates, getToken());
}
