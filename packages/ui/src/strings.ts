/** Complete UI dictionary without any React dependency (used by tests). */
import { MENU_STRINGS, type Dictionary } from '@browser/shared';
import { CHROME_STRINGS } from './strings-chrome.js';
import { PAGE_STRINGS } from './strings-pages.js';

export const ALL_STRINGS: Dictionary = { ...MENU_STRINGS, ...CHROME_STRINGS, ...PAGE_STRINGS };
