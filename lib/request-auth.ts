import { createHash, timingSafeEqual } from 'node:crypto';
import { NextRequest } from 'next/server';
import { verifySessionToken } from './session';

const AUTH_COOKIE_NAME = 'nintendo-deals-auth';

function getExpectedApiKey(): string | undefined {
  return process.env.RATINGS_API_KEY;
}

function getExpectedPassword(): string | undefined {
  return process.env.ACCESS_PASSWORD;
}

// Hashing first gives equal-length buffers, so the comparison time does not reveal the secret length.
export function secretsMatch(provided: string | null | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(provided), digest(expected));
}

export function hasValidApiKey(req: NextRequest): boolean {
  return secretsMatch(req.headers.get('x-api-key'), getExpectedApiKey());
}

export async function hasValidSessionCookie(req: NextRequest): Promise<boolean> {
  const provided = req.cookies.get(AUTH_COOKIE_NAME)?.value;
  const expected = getExpectedPassword();
  return verifySessionToken(provided, expected);
}

export async function isAuthorizedRequest(req: NextRequest): Promise<boolean> {
  return hasValidApiKey(req) || await hasValidSessionCookie(req);
}
