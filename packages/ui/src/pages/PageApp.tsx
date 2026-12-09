import { useEffect } from 'react';
import { BRANDING } from '@browser/shared';
import { useSettings } from '../api.js';
import { LanguageProvider, useT } from '../i18n.js';
import { useAppearance } from '../theme.js';
import { InterstitialPage } from './Interstitial.js';
import { BookmarksPage, DownloadsPage, HistoryPage, TasksPage } from './Library.js';
import { NewTabPage } from './NewTab.js';
import { OnionPage } from './OnionPage.js';
import { ProtectionPage } from './Protection.js';
import { About, SettingsPage } from './Settings.js';
import './pages.css';

function AboutPage() {
  const t = useT();
  useEffect(() => {
    document.title = t('menu.about', { name: BRANDING.productName });
  });
  return (
    <div className="page">
      <div className="page-header">
        <h1>{BRANDING.productName}</h1>
      </div>
      <About t={t} />
    </div>
  );
}

/** The internal host name selects the page: scheme://settings/, scheme://history/, … */
function Router() {
  const page = window.location.hostname;
  const params = new URLSearchParams(window.location.search);
  switch (page) {
    case 'newtab': return <NewTabPage />;
    case 'settings': return <SettingsPage initialSection={params.get('section') ?? undefined} />;
    case 'protection': return <ProtectionPage />;
    case 'history': return <HistoryPage />;
    case 'bookmarks': return <BookmarksPage />;
    case 'downloads': return <DownloadsPage />;
    case 'tasks': return <TasksPage />;
    case 'about': return <AboutPage />;
    case 'onion': return <OnionPage />;
    case 'interstitial': return <InterstitialPage />;
    default: return null;
  }
}

export function PageApp() {
  const [settings] = useSettings();
  useAppearance(settings, 'page');
  return (
    <LanguageProvider settings={settings}>
      <Router />
    </LanguageProvider>
  );
}
