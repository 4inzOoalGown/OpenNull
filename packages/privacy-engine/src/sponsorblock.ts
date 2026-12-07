import { createHash } from 'node:crypto';
import { SPONSORBLOCK_CATEGORIES, type SponsorBlockCategory, type SponsorSegment } from '@browser/shared';

export const SPONSORBLOCK_API = 'https://sponsor.ajay.app';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export function isValidVideoId(id: string): boolean {
  return VIDEO_ID.test(id);
}

/**
 * Builds the privacy-preserving lookup URL: only the first 4 hex characters of
 * the SHA-256 of the video id are sent (k-anonymity), so the server cannot
 * tell which exact video is being watched.
 */
export function buildLookupUrl(videoId: string, categories: readonly SponsorBlockCategory[]): string {
  const prefix = createHash('sha256').update(videoId).digest('hex').slice(0, 4);
  const valid = categories.filter((c) => SPONSORBLOCK_CATEGORIES.includes(c));
  return `${SPONSORBLOCK_API}/api/skipSegments/${prefix}?categories=${encodeURIComponent(JSON.stringify(valid))}&actionTypes=${encodeURIComponent('["skip"]')}`;
}

/** Extracts the segments of one video from the hash-prefix response. Untrusted input – everything is validated. */
export function parseLookupResponse(body: unknown, videoId: string, categories: readonly SponsorBlockCategory[]): SponsorSegment[] {
  if (!Array.isArray(body)) return [];
  const out: SponsorSegment[] = [];
  for (const video of body) {
    if (typeof video !== 'object' || video === null || (video as { videoID?: unknown }).videoID !== videoId) continue;
    const segments = (video as { segments?: unknown }).segments;
    if (!Array.isArray(segments)) continue;
    for (const s of segments.slice(0, 200)) {
      if (typeof s !== 'object' || s === null) continue;
      const { segment, category, actionType } = s as { segment?: unknown; category?: unknown; actionType?: unknown };
      if (actionType !== undefined && actionType !== 'skip') continue;
      if (typeof category !== 'string' || !(categories as readonly string[]).includes(category)) continue;
      if (!Array.isArray(segment) || segment.length !== 2) continue;
      const [start, end] = segment as [unknown, unknown];
      if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) continue;
      if (start < 0 || end <= start || end - start < 0.5) continue;
      out.push({ start, end, category });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export function extractVideoId(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
    let id: string | null = null;
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else if (u.pathname.startsWith('/shorts/') || u.pathname.startsWith('/embed/') || u.pathname.startsWith('/live/')) id = u.pathname.split('/')[2] ?? null;
    return id && isValidVideoId(id) ? id : null;
  } catch {
    return null;
  }
}
