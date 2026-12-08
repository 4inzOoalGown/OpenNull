import type { FilterListCategory, CustomFilterList } from '@browser/shared';

export interface FilterListDefinition {
  id: string;
  name: string;
  category: FilterListCategory;
  url: string;
  homepage: string;
  /** Licence as stated by the list maintainers (verified 2026-12-07 from the list headers / project pages). */
  license: string;
  custom?: boolean;
  /**
   * false: the list is not part of the shipped baseline – the browser downloads it from its
   * maintainer instead. Used when the terms do not clearly allow redistribution.
   */
  bundle?: false;
}

const UBO = 'https://ublockorigin.github.io/uAssets/filters';
const ADG = 'https://filters.adtidy.org/extension/ublock/filters';

/**
 * Lists are updated at runtime from their maintainers. A snapshot of them ships
 * with the application as "baseline" so protection works before the first
 * update (see baseline.ts and docs/LICENSES.md for the redistribution terms).
 */
export const FILTER_CATALOG: readonly FilterListDefinition[] = [
  { id: 'easylist', name: 'EasyList', category: 'ads', url: 'https://easylist.to/easylist/easylist.txt', homepage: 'https://easylist.to/', license: 'GPL-3.0 / CC BY-SA 3.0' },
  { id: 'easylist-germany', name: 'EasyList Germany', category: 'regional', url: 'https://easylist.to/easylistgermany/easylistgermany.txt', homepage: 'https://easylist.to/', license: 'GPL-3.0 / CC BY-SA 3.0' },
  { id: 'peter-lowe', name: "Peter Lowe's Ad and tracking server list", category: 'ads', url: 'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=1&mimetype=plaintext', homepage: 'https://pgl.yoyo.org/adservers/', license: 'unclear (pgl.yoyo.org/license)', bundle: false },
  { id: 'ublock-filters', name: 'uBlock filters', category: 'ads', url: `${UBO}/filters.min.txt`, homepage: 'https://github.com/uBlockOrigin/uAssets', license: 'GPL-3.0' },
  { id: 'ublock-quick-fixes', name: 'uBlock filters – Quick fixes', category: 'ads', url: `${UBO}/quick-fixes.min.txt`, homepage: 'https://github.com/uBlockOrigin/uAssets', license: 'GPL-3.0' },
  { id: 'ublock-unbreak', name: 'uBlock filters – Unbreak', category: 'ads', url: `${UBO}/unbreak.min.txt`, homepage: 'https://github.com/uBlockOrigin/uAssets', license: 'GPL-3.0' },
  { id: 'adguard-base', name: 'AdGuard Base filter (without EasyList)', category: 'ads', url: `${ADG}/2_without_easylist.txt`, homepage: 'https://github.com/AdguardTeam/AdguardFilters', license: 'GPL-3.0' },
  { id: 'easyprivacy', name: 'EasyPrivacy', category: 'privacy', url: 'https://easylist.to/easylist/easyprivacy.txt', homepage: 'https://easylist.to/', license: 'GPL-3.0 / CC BY-SA 3.0' },
  { id: 'ublock-privacy', name: 'uBlock filters – Privacy', category: 'privacy', url: `${UBO}/privacy.min.txt`, homepage: 'https://github.com/uBlockOrigin/uAssets', license: 'GPL-3.0' },
  { id: 'adguard-tracking', name: 'AdGuard Tracking Protection filter', category: 'privacy', url: `${ADG}/3.txt`, homepage: 'https://github.com/AdguardTeam/AdguardFilters', license: 'GPL-3.0' },
  { id: 'adguard-url-tracking', name: 'AdGuard URL Tracking filter', category: 'privacy', url: `${ADG}/17.txt`, homepage: 'https://github.com/AdguardTeam/AdguardFilters', license: 'GPL-3.0' },
  { id: 'ublock-badware', name: 'uBlock filters – Badware risks', category: 'security', url: `${UBO}/badware.min.txt`, homepage: 'https://github.com/uBlockOrigin/uAssets', license: 'GPL-3.0' },
  { id: 'urlhaus', name: 'Online Malicious URL Blocklist (URLhaus)', category: 'security', url: 'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-ag-online.txt', homepage: 'https://gitlab.com/malware-filter/urlhaus-filter', license: 'MIT / CC0-1.0' },
  { id: 'phishing', name: 'Phishing URL Blocklist', category: 'security', url: 'https://malware-filter.gitlab.io/malware-filter/phishing-filter-ag.txt', homepage: 'https://gitlab.com/malware-filter/phishing-filter', license: 'MIT / CC0-1.0' },
  { id: 'easylist-cookie', name: 'EasyList Cookie List', category: 'annoyances', url: 'https://secure.fanboy.co.nz/fanboy-cookiemonster_ubo.txt', homepage: 'https://easylist.to/', license: 'CC BY 3.0' },
  { id: 'ublock-annoyances', name: 'uBlock filters – Annoyances', category: 'annoyances', url: `${UBO}/annoyances.min.txt`, homepage: 'https://github.com/uBlockOrigin/uAssets', license: 'GPL-3.0' },
  { id: 'adguard-annoyances', name: 'AdGuard Annoyances filter', category: 'annoyances', url: `${ADG}/14.txt`, homepage: 'https://github.com/AdguardTeam/AdguardFilters', license: 'GPL-3.0' },
];

/**
 * Store entry of the scriptlet library that versions before 0.2 downloaded at runtime.
 * The library now ships with the application (see scriptlets.ts); the old file is removed on start.
 */
export const LEGACY_RESOURCES_ID = '_resources';
export const CUSTOM_RULES_ID = '_user-rules';

export function fullCatalog(customLists: readonly CustomFilterList[]): FilterListDefinition[] {
  return [
    ...FILTER_CATALOG,
    ...customLists.map((l): FilterListDefinition => ({ id: l.id, name: l.name, category: 'custom', url: l.url, homepage: '', license: 'unknown (added by user)', custom: true })),
  ];
}

/** Lists that may ship inside the installer as part of the baseline (see THIRD_PARTY_NOTICES.md). */
export function bundledLists<T extends Pick<FilterListDefinition, 'bundle'>>(defs: readonly T[]): T[] {
  return defs.filter((d) => d.bundle !== false);
}
