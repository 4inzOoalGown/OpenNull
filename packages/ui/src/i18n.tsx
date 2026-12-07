import { createContext, useContext, type ReactNode } from 'react';
import { resolveLanguage, translate, type Language, type Settings } from '@browser/shared';
import { ALL_STRINGS as STRINGS } from './strings.js';

const LanguageContext = createContext<Language>('en');

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

export function LanguageProvider({ settings, children }: { settings: Settings | undefined; children: ReactNode }) {
  const lang = resolveLanguage(settings?.general.language ?? 'system', navigator.language);
  return <LanguageContext.Provider value={lang}>{children}</LanguageContext.Provider>;
}

export function useT(): Translate {
  const lang = useContext(LanguageContext);
  return (key, vars) => translate(STRINGS, lang, key, vars);
}

export function useLanguage(): Language {
  return useContext(LanguageContext);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDateTime(time: number | null, lang: Language): string {
  if (!time) return '–';
  return new Date(time).toLocaleString(lang === 'de' ? 'de-CH' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatNumber(n: number, lang: Language): string {
  return n.toLocaleString(lang === 'de' ? 'de-CH' : 'en-GB');
}
