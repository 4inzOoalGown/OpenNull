/**
 * YouTube compatibility module (runs only in the top frame of youtube.com).
 *
 * Primary ad blocking on YouTube is done by filter-list scriptlets (which strip
 * ad placements from the player data) and network filters. This module adds:
 *   1. a conservative fallback for ads that still reach the player:
 *      click the skip button when YouTube offers one, otherwise jump to the end
 *      of the ad clip. The playback rate is never touched.
 *   2. optional SponsorBlock segment skipping.
 * It observes only the player element's class attribute – no polling of the whole DOM.
 */
import { ipcRenderer } from 'electron';
import { IPC_CONTENT_EVENT, IPC_CONTENT_SPONSOR, type SponsorSegment } from '@browser/shared';

const SKIP_SELECTORS = '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

function currentVideoId(): string | null {
  const url = new URL(window.location.href);
  let id: string | null = null;
  if (url.pathname === '/watch') id = url.searchParams.get('v');
  else if (url.pathname.startsWith('/shorts/') || url.pathname.startsWith('/live/')) id = url.pathname.split('/')[2] ?? null;
  return id && VIDEO_ID.test(id) ? id : null;
}

export function startYouTubeModule(config: { fallbackSkip: boolean; sponsorBlock: boolean }): void {
  if (!config.fallbackSkip && !config.sponsorBlock) return;

  let player: HTMLElement | null = null;
  let video: HTMLVideoElement | null = null;
  let classObserver: MutationObserver | null = null;
  let segments: SponsorSegment[] = [];
  let segmentsFor: string | null = null;
  let adAttempts = 0;
  let lastAdSrc = '';
  let wasMutedByUs = false;

  const isAdShowing = () => player !== null && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));

  const handleAd = () => {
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
    adAttempts += 1;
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
      return;
    }
    if (adAttempts === 1) ipcRenderer.send(IPC_CONTENT_EVENT, 'youtube-ad-skipped');
  };

  const onTimeUpdate = () => {
    if (!video) return;
    if (isAdShowing()) {
      handleAd();
      return;
    }
    if (!config.sponsorBlock || segments.length === 0 || video.seeking) return;
    const t = video.currentTime;
    for (const segment of segments) {
      if (t >= segment.start && t < segment.end - 0.3) {
        video.currentTime = Math.min(segment.end, Number.isFinite(video.duration) ? video.duration : segment.end);
        break;
      }
    }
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
    const foundPlayer = document.querySelector<HTMLElement>('#movie_player, .html5-video-player');
    const foundVideo = foundPlayer?.querySelector<HTMLVideoElement>('video') ?? null;
    if (!foundPlayer || !foundVideo) return false;
    if (foundPlayer !== player) {
      classObserver?.disconnect();
      player = foundPlayer;
      classObserver = new MutationObserver(handleAd);
      classObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
    }
    if (foundVideo !== video) {
      video?.removeEventListener('timeupdate', onTimeUpdate);
      video = foundVideo;
      video.addEventListener('timeupdate', onTimeUpdate, { passive: true });
      video.addEventListener('loadeddata', handleAd, { passive: true });
    }
    handleAd();
    return true;
  };

  // The player is created lazily and survives in-page navigation; a few cheap retries are enough.
  const tryAttach = (retries: number) => {
    if (attach() || retries <= 0) return;
    setTimeout(() => tryAttach(retries - 1), 500);
  };
  const onNavigate = () => {
    loadSegments();
    tryAttach(20);
  };
  document.addEventListener('yt-navigate-finish', onNavigate);
  document.addEventListener('yt-page-data-updated', onNavigate);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onNavigate, { once: true });
  else onNavigate();
}
