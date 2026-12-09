/**
 * Cookie dialogs for the end-to-end tests, served by the fixture server and by the stand-in Tor's
 * closed world. They use the markup that two autoconsent rules shipped with the browser look for
 * ("Complianz banner", "consentmanager-ncmp"), so the real rules are tested – nothing test-only.
 * Every answer the page receives is reported as a request to /consent-answer/<answer>.
 */

/**
 * Records, at every rendering step – the only moments a user could see anything – whether the dialog
 * ([data-probe]) and the ad that a cosmetic filter hides all along (#ad, if present) are displayed.
 */
const RENDER_PROBE = `
  window.frames_ = 0; window.bannerShown = 0; window.bannerIntersected = 0; window.adShown = 0;
  const probe = document.querySelector('[data-probe]');
  const ad = document.getElementById('ad');
  const tick = () => {
    window.frames_ += 1;
    if (probe.isConnected && getComputedStyle(probe).display !== 'none') window.bannerShown += 1;
    if (ad && getComputedStyle(ad).display !== 'none') window.adShown += 1;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const observer = new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) window[e.target === ad ? 'adShown' : 'bannerIntersected'] += 1; });
  observer.observe(probe);
  if (ad) observer.observe(ad);
`;

const BANNER_STYLE = 'position:fixed;left:0;right:0;bottom:0;height:180px;background:#d00000;color:#fff;font:16px sans-serif;padding:16px;z-index:10';

/**
 * Complianz. `filtered` adds the class that the test filter rule `##.filtered .cmplz-cookiebanner`
 * (like EasyList Cookie's rule for this dialog) uses to hide it.
 */
export function complianzPage(filtered: boolean): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Consent</title></head>
<body class="${filtered ? 'filtered' : ''}" style="margin:0;background:#fff">
<h1>Page with a cookie dialog</h1>
<div class="ad-banner" id="ad">ad</div>
<div id="cmplz-cookiebanner-container"><div class="cmplz-cookiebanner" data-probe style="${BANNER_STYLE}">
  <p>Wir verwenden Cookies.</p>
  <button class="cmplz-btn cmplz-accept">Alle akzeptieren</button>
  <button class="cmplz-btn cmplz-deny">Ablehnen</button>
</div></div>
<script>
  const answer = (value) => {
    document.cookie = 'cmplz_banner-status=dismissed; path=/';
    document.cookie = 'cmplz_choice=' + value + '; path=/';
    fetch('/consent-answer/' + value);
    document.getElementById('cmplz-cookiebanner-container').remove();
  };
  document.querySelector('.cmplz-accept').addEventListener('click', () => answer('accept'));
  document.querySelector('.cmplz-deny').addEventListener('click', () => answer('deny'));
  ${RENDER_PROBE}
</script>
</body></html>`;
}

/** consentmanager.net "ncmp": rejecting goes through the page's own function (main-world snippet). */
export function ncmpPage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Consent ncmp</title></head>
<body style="margin:0;background:#fff">
<h1>Page with a consentmanager dialog</h1>
<div id="ncmp__tool"><div class="ncmp__banner ncmp__active" data-probe style="${BANNER_STYLE}">
  <p>Cookies?</p><button id="ncmp-accept">OK</button>
</div></div>
<script>
  window.__npcmp = (action) => {
    fetch('/consent-answer/ncmp-' + action);
    document.querySelector('.ncmp__banner').classList.remove('ncmp__active');
    document.querySelector('.ncmp__banner').style.display = 'none';
  };
  document.getElementById('ncmp-accept').addEventListener('click', () => window.__npcmp('save'));
  ${RENDER_PROBE}
</script>
</body></html>`;
}

/** A dialog of no known provider whose only button accepts: it must be left alone. */
export function acceptOnlyPage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Consent accept only</title></head>
<body style="margin:0;background:#fff">
<h1>Page with an accept-only cookie notice</h1>
<div id="opennull-test-notice" role="dialog" data-probe style="${BANNER_STYLE}">
  <p>This website uses cookies to improve your experience. By continuing you accept our use of cookies.</p>
  <button id="opennull-test-accept">Accept all cookies</button>
</div>
<script>
  document.getElementById('opennull-test-accept').addEventListener('click', () => fetch('/consent-answer/accept-only'));
  ${RENDER_PROBE}
</script>
</body></html>`;
}
