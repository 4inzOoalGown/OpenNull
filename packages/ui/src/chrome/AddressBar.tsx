import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { displayUrl, hostnameOf, type Suggestion, type TabState } from '@browser/shared';
import { call, useEvent } from '../api.js';
import { Icon, type IconName } from '../icons.js';
import { useT } from '../i18n.js';

const CONNECTION_ICON: Record<TabState['connection'], IconName> = { secure: 'lock', insecure: 'warning', internal: 'settings', local: 'file', onion: 'onion', none: 'search' };
const KIND_ICON: Record<Suggestion['kind'], IconName> = { search: 'search', history: 'history', bookmark: 'star', url: 'globe' };

interface Props {
  tab: TabState | null;
  bookmarked: boolean;
  onToggleBookmark: () => void;
  suggestions: Suggestion[];
  setSuggestions: (list: Suggestion[]) => void;
}

export function AddressBar({ tab, bookmarked, onToggleBookmark, suggestions, setSuggestions }: Props) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState(-1);
  const requestId = useRef(0);
  const tabId = tab?.id ?? null;
  const url = tab?.url ?? '';

  // Show the page URL whenever the user is not typing.
  useEffect(() => {
    if (!editing) setValue(displayUrl(url));
  }, [url, tabId, editing]);
  // Switching tabs always abandons an edit in progress.
  useEffect(() => {
    setEditing(false);
    setSuggestions([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);

  useEvent('ui-command', (command) => {
    if (command === 'focus-address') {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  });

  const close = () => {
    setSuggestions([]);
    setSelected(-1);
  };

  const onChange = (text: string) => {
    setValue(text);
    setEditing(true);
    setSelected(-1);
    const current = ++requestId.current;
    if (text.trim() === '') return close();
    void call('suggest.query', text).then((list) => {
      if (current === requestId.current) setSuggestions(list);
    });
  };

  const go = (input: string) => {
    if (!tab || input.trim() === '') return;
    setEditing(false);
    close();
    inputRef.current?.blur();
    void call('tabs.navigate', { tabId: tab.id, input });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      go(selected >= 0 && suggestions[selected] ? suggestions[selected].url : value);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (suggestions.length) close();
      else {
        setEditing(false);
        setValue(displayUrl(url));
        inputRef.current?.select();
      }
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!suggestions.length) return;
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      // -1 means "what I typed"; cycle through typed text and all suggestions.
      setSelected((s) => ((s + 1 + delta + suggestions.length + 1) % (suggestions.length + 1)) - 1);
    }
  };

  const connection = tab?.connection ?? 'none';
  const showStar = tab !== null && /^(https?|file):/.test(url) && !tab.interstitial;

  return (
    <>
      <div className="address">
        <span className={`icon-btn small conn ${connection}`} title={t(`conn.${connection}`)} role="img" aria-label={t(`conn.${connection}`)}>
          <Icon name={CONNECTION_ICON[connection]} size={14} />
        </span>
        <input
          ref={inputRef}
          type="text"
          spellCheck={false}
          autoComplete="off"
          aria-label={t('address.placeholder')}
          placeholder={t('address.placeholder')}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={() => {
            // Delay so a click on a suggestion still registers.
            setTimeout(() => {
              if (document.activeElement !== inputRef.current) {
                setEditing(false);
                close();
              }
            }, 120);
          }}
          onKeyDown={onKeyDown}
        />
        {tab && tab.zoomPercent !== 100 && (
          <button className="zoom-chip num" title={t('address.zoomReset')} onClick={() => void call('tabs.command', { tabId: tab.id, command: 'zoom-reset' })}>
            {tab.zoomPercent} %
          </button>
        )}
        {tab?.pageColors && (
          // Forced dark mode is on: one click shows this site in its own colours again (and back).
          <button
            className="icon-btn small page-colors-btn"
            style={{ width: 26, height: 26 }}
            title={tab.pageColors === 'dark' ? t('address.pageOwnColors') : t('address.pageDark')}
            aria-pressed={tab.pageColors === 'dark'}
            onClick={() => {
              const host = hostnameOf(tab.url);
              if (host) void call('site.setSetting', { host, key: 'darkMode', value: tab.pageColors === 'dark' ? false : null });
            }}
          >
            <Icon name={tab.pageColors === 'dark' ? 'moon' : 'sun'} size={15} />
          </button>
        )}
        {showStar && (
          <button className="icon-btn small" style={{ width: 26, height: 26 }} title={bookmarked ? t('address.bookmarked') : t('address.bookmark')} aria-pressed={bookmarked} onClick={onToggleBookmark}>
            <Icon name="star" size={15} filled={bookmarked} />
          </button>
        )}
      </div>
      {suggestions.length > 0 && (
        <div className="popup suggest" role="listbox">
          {suggestions.map((s, i) => (
            <div key={`${s.kind}-${s.url}`} role="option" aria-selected={i === selected} className={`suggest-item${i === selected ? ' selected' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => go(s.url)}>
              <Icon name={KIND_ICON[s.kind]} size={14} />
              <span className="ellipsis grow">
                {s.title}
                {s.kind !== 'search' && s.title !== s.url && <span className="faint"> — {s.url}</span>}
              </span>
              <span className="kind">{t(`suggest.${s.kind}`)}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
