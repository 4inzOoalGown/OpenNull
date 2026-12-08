import { describe, expect, it } from 'vitest';
import { buildLookupUrl, extractVideoId, isThirdParty, isTrackingParam, isValidVideoId, parseLookupResponse, registrableDomain, stripTrackingParams } from '@browser/privacy-engine';

describe('stripTrackingParams', () => {
  it('removes known tracking parameters and keeps the rest byte for byte', () => {
    expect(stripTrackingParams('https://shop.example/p?id=5&utm_source=news&utm_medium=mail')).toBe('https://shop.example/p?id=5');
    expect(stripTrackingParams('https://a.example/?fbclid=X')).toBe('https://a.example/');
    expect(stripTrackingParams('https://a.example/x?a=%20b+c&gclid=1#frag')).toBe('https://a.example/x?a=%20b+c#frag');
    expect(stripTrackingParams('https://a.example/?UTM_Campaign=x&q=1')).toBe('https://a.example/?q=1');
  });
  it('returns null when nothing changes', () => {
    expect(stripTrackingParams('https://a.example/?q=utm_source')).toBeNull();
    expect(stripTrackingParams('https://a.example/path')).toBeNull();
    expect(stripTrackingParams('not a url?utm_source=x')).toBeNull();
  });
  it('never touches sign-in, payment or signed URLs', () => {
    for (const url of [
      'https://login.example/oauth2/authorize?client_id=1&utm_source=x',
      'https://idp.example/saml/sso?utm_source=x',
      'https://pay.example/checkout?utm_source=x',
      'https://cdn.example/file.zip?X-Amz-Signature=abc&utm_source=x',
      'https://app.example/cb?code=abc&state=xyz&utm_source=x',
      'https://files.example/d?token=abc&fbclid=1',
      'https://storage.example/o?sig=abc&se=2026&gclid=1',
    ]) {
      expect(stripTrackingParams(url), url).toBeNull();
    }
  });
  it('ignores non-web schemes', () => {
    expect(stripTrackingParams('file:///c:/x?utm_source=a')).toBeNull();
  });
  it('classifies parameter names', () => {
    expect(isTrackingParam('utm_anything')).toBe(true);
    expect(isTrackingParam('msclkid')).toBe(true);
    expect(isTrackingParam('id')).toBe(false);
    expect(isTrackingParam('automation')).toBe(false);
  });
});

describe('third-party detection', () => {
  it('compares registrable domains', () => {
    expect(isThirdParty('cdn.example.com', 'www.example.com')).toBe(false);
    expect(isThirdParty('tracker.net', 'www.example.com')).toBe(true);
    expect(isThirdParty('a.co.uk', 'b.co.uk')).toBe(true);
    expect(isThirdParty('x.example.co.uk', 'example.co.uk')).toBe(false);
    expect(isThirdParty('', 'example.com')).toBe(false);
    expect(registrableDomain('127.0.0.1')).toBe('127.0.0.1');
  });
});

describe('SponsorBlock client', () => {
  it('only sends a 4-character hash prefix, never the video id', () => {
    const url = buildLookupUrl('dQw4w9WgXcQ', ['sponsor', 'intro']);
    expect(url).toMatch(/^https:\/\/sponsor\.ajay\.app\/api\/skipSegments\/[0-9a-f]{4}\?/);
    expect(url).not.toContain('dQw4w9WgXcQ');
    expect(decodeURIComponent(url)).toContain('["sponsor","intro"]');
  });
  it('extracts video ids from YouTube URLs only', () => {
    expect(extractVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5')).toBe('dQw4w9WgXcQ');
    expect(extractVideoId('https://www.youtube.com/shorts/abcdefghijk')).toBe('abcdefghijk');
    expect(extractVideoId('https://evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(extractVideoId('https://www.youtube.com/watch?v=short')).toBeNull();
    expect(isValidVideoId('../../etc/pw')).toBe(false);
  });
  it('validates the untrusted server response', () => {
    const body = [
      { videoID: 'other______', segments: [{ segment: [1, 2], category: 'sponsor', actionType: 'skip' }] },
      {
        videoID: 'dQw4w9WgXcQ',
        segments: [
          { segment: [30, 60], category: 'sponsor', actionType: 'skip' },
          { segment: [5, 10], category: 'intro', actionType: 'skip' },
          { segment: [70, 65], category: 'sponsor' },
          { segment: ['a', 9], category: 'sponsor' },
          { segment: [80, 90], category: 'not-selected' },
          { segment: [100, 110], category: 'sponsor', actionType: 'mute' },
          { segment: [-5, 3], category: 'sponsor' },
          { segment: [1, Infinity], category: 'sponsor' },
          null,
        ],
      },
    ];
    expect(parseLookupResponse(body, 'dQw4w9WgXcQ', ['sponsor', 'intro'])).toEqual([
      { start: 5, end: 10, category: 'intro' },
      { start: 30, end: 60, category: 'sponsor' },
    ]);
    expect(parseLookupResponse({ evil: true }, 'dQw4w9WgXcQ', ['sponsor'])).toEqual([]);
    expect(parseLookupResponse(null, 'dQw4w9WgXcQ', ['sponsor'])).toEqual([]);
  });
});
