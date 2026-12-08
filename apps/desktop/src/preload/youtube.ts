/**
 * YouTube compatibility module – the part that runs inside the page
 * (top frame of youtube.com only, isolated world).
 *
 * Preventing advertising is done elsewhere: by the module's rule patches and
 * the filter lists, which strip ad placements from the player data at document
 * start and stop ad requests in the network layer. This file only
 *   1. checks that this worked (probe) and reports what playback looked like
 *      (report) – the browser uses both to judge the health of its patches;
 *   2. skips an ad clip that reached the player anyway (last resort, counted);
 *   3. applies optional SponsorBlock segments.
 * It never changes timers, the clock or the playback rate, never hides a
 * warning and never reports an ad as watched.
 */
import { ipcRenderer, webFrame } from 'electron';
import { IPC_CONTENT_EVENT, IPC_CONTENT_SPONSOR, IPC_CONTENT_YT_PROBE, IPC_CONTENT_YT_REPORT, type SponsorSegment } from '@browser/shared';

const SKIP_SELECTORS = '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
/**
 * One report per video, sent when the first of these happens: this much time has passed, or the
 * page moves on to another video. (A message sent while a document is being unloaded is not
 * reliably delivered – and not accepted, because its sender can no longer be verified.)
 */
const OBSERVE_MS = 10_000;

/** Read-only look at the player data, executed in the page's own world. The result is untrusted and validated by the browser. */
const PROBE = `(() => { try {
  const cfg = window.ytcfg && typeof window.ytcfg.get === 'function' ? window.ytcfg : null;
  const adKeys = (o) => !o ? [] : ['adPlacements', 'playerAds', 'adSlots'].filter((k) => o[k] != null && (!Array.isArray(o[k]) || o[k].length > 0));
  const p = document.querySelector('#movie_player');
  let current = null; try { current = p && typeof p.getPlayerResponse === 'function' ? p.getPlayerResponse() : null; } catch (e) {}
  const build = /\\/player\\/([A-Za-z0-9_-]+)\\//.exec(cfg ? String(cfg.get('PLAYER_JS_URL') || '') : '');
  return { clientVersion: cfg ? String(cfg.get('INNERTUBE_CLIENT_VERSION') || '') : null, playerBuild: build ? build[1] : null, initialAdKeys: adKeys(window.ytInitialPlayerResponse), playerAdKeys: adKeys(current) };
} catch (e) { return null; } })()`;

function currentVideoId(): string | null {
  const url = new URL(window.location.href);
  let id: string | null = null;
  if (url.pathname === '/watch') id = url.searchParams.get('v');
  else if (url.pathname.startsWith('/shorts/') || url.pathname.startsWith('/live/') || url.pathname.startsWith('/embed/')) id = url.pathname.split('/')[2] ?? null;
  return id && VIDEO_ID.test(id) ? id : null;
}

function currentSurface(): 'watch' | 'shorts' | 'live' | 'embed' | 'other' {
  const path = window.location.pathname;
  if (path === '/watch') return 'watch';
  if (path.startsWith('/shorts/')) return 'shorts';
  if (path.startsWith('/live/')) return 'live';
  if (path.startsWith('/embed/')) return 'embed';
  return 'other';
}

interface Observation {
  videoId: string | null;
  surface: ReturnType<typeof currentSurface>;
  startedAt: number;
  playerSeenAt: number | null;
  firstPlayAt: number | null;
  firstFrameAt: number | null;
  bufferingMs: number;
  bufferingSince: number | null;
  adShownMs: number;
  adSince: number | null;
  adsSkipped: number;
  enforcementMessage: boolean;
  playerError: string | null;
  playedSeconds: number;
  lastTime: number | null;
  probe: unknown;
  sent: boolean;
}

export function startYouTubeModule(config: { fallbackSkip: boolean; sponsorBlock: boolean; watch: boolean }): void {
  if (!config.fallbackSkip && !config.sponsorBlock && !config.watch) return;

  let player: HTMLElement | null = null;
  let video: HTMLVideoElement | null = null;
  let classObserver: MutationObserver | null = null;
  let segments: SponsorSegment[] = [];
  let segmentsFor: string | null = null;
  let adAttempts = 0;
  let lastAdSrc = '';
  let wasMutedByUs = false;
  let observation: Observation | null = null;
  let observeTimer: ReturnType<typeof setInterval> | null = null;
  let firstDocument = true;

  const isAdShowing = () => player !== null && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));
  const sinceStart = () => (observation ? Math.round(performance.now() - observation.startedAt) : 0);

  // ----------------------------------------------------------------- observation (patch health, diagnostics)

  const finishObservation = () => {
    const o = observation;
    if (observeTimer) clearInterval(observeTimer);
    observeTimer = null;
    if (!o || o.sent) return;
    o.sent = true;
    const now = performance.now();
    if (o.bufferingSince !== null) o.bufferingMs += now - o.bufferingSince;
    if (o.adSince !== null) o.adShownMs += now - o.adSince;
    const quality = video && typeof video.getVideoPlaybackQuality === 'function' ? video.getVideoPlaybackQuality() : null;
    const probe = (typeof o.probe === 'object' && o.probe !== null ? o.probe : {}) as Record<string, unknown>;
    ipcRenderer.send(IPC_CONTENT_YT_REPORT, {
      ...probe,
      videoId: o.videoId, surface: o.surface, playerSeenAt: o.playerSeenAt, firstPlayAt: o.firstPlayAt, firstFrameAt: o.firstFrameAt,
      bufferingMs: o.bufferingMs, adShownMs: o.adShownMs, adsSkipped: o.adsSkipped, enforcementMessage: o.enforcementMessage, playerError: o.playerError,
      totalFrames: quality?.totalVideoFrames ?? 0, droppedFrames: quality?.droppedVideoFrames ?? 0, playedSeconds: o.playedSeconds, observedMs: now - o.startedAt,
    });
  };

  const checkPage = () => {
    const o = observation;
    if (!o) return;
    // Seen, not hidden: a warning the user gets must be visible to the browser's own diagnostics too.
    if (!o.enforcementMessage && document.querySelector('ytd-enforcement-message-view-model')) o.enforcementMessage = true;
    if (!o.playerError && player) {
      const error = player.querySelector<HTMLElement>('.ytp-error-content-wrap');
      if (error && error.offsetParent !== null) o.playerError = (error.innerText || 'error').slice(0, 160);
    }
    if (performance.now() - o.startedAt >= OBSERVE_MS) finishObservation();
  };

  const runProbe = () => {
    const o = observation;
    webFrame.executeJavaScript(PROBE).then(
      (result: unknown) => {
        if (!result || typeof result !== 'object') return;
        // The embedded initial data only describes the document that was loaded, not later in-page navigations.
        const probe = firstDocument ? result : { ...(result as object), initialAdKeys: [] };
        if (o && observation === o) o.probe = probe;
        ipcRenderer.send(IPC_CONTENT_YT_PROBE, probe);
      },
      () => undefined,
    );
  };

  const beginObservation = (startedAt: number) => {
    finishObservation();
    if (!config.watch || currentSurface() === 'other') {
      observation = null;
      return;
    }
    observation = {
      videoId: currentVideoId(), surface: currentSurface(), startedAt, playerSeenAt: null, firstPlayAt: null, firstFrameAt: null, bufferingMs: 0, bufferingSince: null,
      adShownMs: 0, adSince: null, adsSkipped: 0, enforcementMessage: false, playerError: null, playedSeconds: 0, lastTime: null, probe: null, sent: false,
    };
    observeTimer = setInterval(checkPage, 2000);
  };

  const noteAdState = () => {
    const o = observation;
    if (!o || o.sent) return;
    const ad = isAdShowing();
    const now = performance.now();
    if (ad && o.adSince === null) o.adSince = now;
    else if (!ad && o.adSince !== null) {
      o.adShownMs += now - o.adSince;
      o.adSince = null;
    }
  };

  // ----------------------------------------------------------------- last resort: an ad reached the player

  const handleAd = () => {
    noteAdState();
    if (!config.fallbackSkip || !player || !video) return;
    if (!isAdShowing()) {
      if (wasMutedByUs) {
        video.muted = false;
        wasMutedByUs = false;
      }
      adAttempts = 0;
      return;
    }
    // New ad clip → new budget. A fixed budget per clip makes endless loops impossible.
    if (video.currentSrc !== lastAdSrc) {
      lastAdSrc = video.currentSrc;
      adAttempts = 0;
    }
    if (adAttempts >= 3) return;
    if (!video.muted) {
      video.muted = true;
      wasMutedByUs = true;
    }
    const button = player.querySelector<HTMLElement>(SKIP_SELECTORS);
    if (button && button.offsetParent !== null) {
      button.click();
    } else if (Number.isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.2) {
      video.currentTime = video.duration;
    } else {
      // Nothing to act on yet (clip length unknown): not an attempt – the next player event tries again.
      return;
    }
    adAttempts += 1;
    if (adAttempts === 1) {
      if (observation && !observation.sent) observation.adsSkipped += 1;
      ipcRenderer.send(IPC_CONTENT_EVENT, 'youtube-ad-skipped');
    }
  };

  const onTimeUpdate = () => {
    if (!video) return;
    if (isAdShowing()) {
      handleAd();
      return;
    }
    const o = observation;
    const t = video.currentTime;
    if (o && !o.sent) {
      if (o.firstFrameAt === null && t > 0.05 && !video.paused) o.firstFrameAt = sinceStart();
      // Only normal forward playback counts as "played" (no seeks, no jumps).
      if (o.lastTime !== null && t > o.lastTime && t - o.lastTime < 1.5) o.playedSeconds += t - o.lastTime;
      o.lastTime = t;
    }
    if (!config.sponsorBlock || segments.length === 0 || video.seeking) return;
    for (const segment of segments) {
      if (t >= segment.start && t < segment.end - 0.3) {
        video.currentTime = Math.min(segment.end, Number.isFinite(video.duration) ? video.duration : segment.end);
        if (o) o.lastTime = null;
        break;
      }
    }
  };

  const onPlaying = () => {
    const o = observation;
    if (!o || o.sent) return;
    if (o.bufferingSince !== null) {
      o.bufferingMs += performance.now() - o.bufferingSince;
      o.bufferingSince = null;
    }
    if (o.firstPlayAt === null && !isAdShowing()) o.firstPlayAt = sinceStart();
  };
  const onWaiting = () => {
    const o = observation;
    if (o && !o.sent && o.bufferingSince === null) o.bufferingSince = performance.now();
  };

  const loadSegments = () => {
    if (!config.sponsorBlock) return;
    const id = currentVideoId();
    if (id === segmentsFor) return;
    segmentsFor = id;
    segments = [];
    if (!id) return;
    ipcRenderer.invoke(IPC_CONTENT_SPONSOR, id).then(
      (result: unknown) => {
        if (segmentsFor !== id || !Array.isArray(result)) return;
        segments = (result as SponsorSegment[]).filter((s) => typeof s?.start === 'number' && typeof s?.end === 'number' && s.end > s.start);
      },
      () => undefined,
    );
  };

  const attach = () => {
    const foundPlayer = document.querySelector<HTMLElement>('#movie_player, #shorts-player, .html5-video-player');
    const foundVideo = foundPlayer?.querySelector<HTMLVideoElement>('video') ?? null;
    if (!foundPlayer || !foundVideo) return false;
    if (observation && observation.playerSeenAt === null) observation.playerSeenAt = sinceStart();
    if (foundPlayer !== player) {
      classObserver?.disconnect();
      player = foundPlayer;
      classObserver = new MutationObserver(handleAd);
      classObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
    }
    if (foundVideo !== video) {
      if (video) {
        video.removeEventListener('timeupdate', onTimeUpdate);
        video.removeEventListener('loadeddata', handleAd);
        video.removeEventListener('durationchange', handleAd);
        video.removeEventListener('playing', onPlaying);
        video.removeEventListener('waiting', onWaiting);
      }
      video = foundVideo;
      video.addEventListener('timeupdate', onTimeUpdate, { passive: true });
      video.addEventListener('loadeddata', handleAd, { passive: true });
      video.addEventListener('durationchange', handleAd, { passive: true });
      video.addEventListener('playing', onPlaying, { passive: true });
      video.addEventListener('waiting', onWaiting, { passive: true });
      // Playback that is already running when we attach.
      if (!foundVideo.paused && foundVideo.readyState >= 3) onPlaying();
    }
    handleAd();
    return true;
  };

  // The player is created lazily and survives in-page navigation; a few cheap retries are enough.
  let attachGeneration = 0;
  const tryAttach = (retries: number, generation: number) => {
    if (generation !== attachGeneration) return;
    const attached = attach();
    if (attached && config.watch) runProbe();
    if (attached || retries <= 0) return;
    setTimeout(() => tryAttach(retries - 1, generation), 500);
  };
  let lastNavigation = '';
  const onNavigate = (startedAt: number) => {
    // Several of YouTube's events announce the same navigation.
    const key = window.location.href;
    if (key === lastNavigation && observation && !observation.sent) return;
    lastNavigation = key;
    beginObservation(startedAt);
    loadSegments();
    attachGeneration += 1;
    tryAttach(20, attachGeneration);
  };
  let inPageStart: number | null = null;
  document.addEventListener('yt-navigate-start', () => {
    // Leaving the current video: its observation ends here.
    finishObservation();
    inPageStart = performance.now();
    firstDocument = false;
  });
  document.addEventListener('yt-navigate-finish', () => onNavigate(inPageStart ?? 0));
  document.addEventListener('yt-page-data-updated', () => onNavigate(inPageStart ?? 0));
  window.addEventListener('pagehide', finishObservation);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => onNavigate(0), { once: true });
  else onNavigate(0);
}
