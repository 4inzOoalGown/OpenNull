import { ipcRenderer, webFrame } from 'electron';
import AutoConsent, { evalSnippets, type CompactCMPRuleset, type Config, type ContentScriptMessage } from '@duckduckgo/autoconsent';
import { IPC_CONTENT_CONSENT_REPORT, IPC_CONTENT_CONSENT_RULES } from '@browser/shared';
import type { UserStyles } from './user-styles.js';

/**
 * Answers cookie dialogs with "reject" (DuckDuckGo autoconsent). Runs in this isolated world like
 * the rest of the content script. Nothing is ever accepted: autoAction is 'optOut' and the heuristic
 * mode, which may click a dialog's only button, stays off.
 */
export const CONSENT_CONFIG: Partial<Config> = {
  enabled: true,
  autoAction: 'optOut',
  disabledCmps: [],
  enablePrehide: true,
  enableCosmeticRules: true,
  enableGeneratedRules: true,
  enableHeuristicDetection: false,
  heuristicMode: 'off',
  detectRetries: 20,
  isMainWorld: false,
  prehideTimeout: 2000,
  visualTest: false,
  logs: { lifecycle: false, rulesteps: false, detectionsteps: false, evals: false, errors: false, messages: false, waits: false },
};

type Snippets = typeof evalSnippets;

/**
 * Filter lists such as EasyList Cookie hide many of these dialogs with `display: none`. Autoconsent
 * only acts on a dialog it sees, so it would leave every hidden one unanswered. Where an element it
 * asks about exists but is not shown, the question is asked again as the page shows it – with our
 * cosmetic stylesheets taken out for that one synchronous check, so nothing flickers.
 */
export function seeThroughOwnFilters(consent: AutoConsent, styles: UserStyles): void {
  const actions = consent.domActions;
  const plain = actions.elementVisible.bind(actions);
  actions.elementVisible = (selector, check = 'all') => {
    const result = plain(selector, check);
    if (styles.empty || styles.exhausted) return result;
    if (actions.elementSelector(selector).length === 0 || plain(selector, 'all')) return result;
    return styles.without(() => plain(selector, check));
  };
}

export function startConsent(styles: UserStyles): void {
  let consent: AutoConsent | null = null;

  const send = async (message: ContentScriptMessage): Promise<void> => {
    switch (message.type) {
      case 'eval': {
        // Main-world code is only ever one of the library's own snippets, looked up here by name –
        // the code text that comes with the message is not used.
        await Promise.resolve(); // the library registers the pending call after sending it
        const id = message.snippetId;
        const snippet = id && Object.hasOwn(evalSnippets, id) ? (evalSnippets[id as keyof Snippets] as () => unknown) : null;
        let result = false;
        if (snippet) {
          try {
            result = Boolean(await webFrame.executeJavaScript(`(${snippet.toString()})()`));
          } catch {
            result = false;
          }
        }
        void consent?.receiveMessageCallback({ type: 'evalResp', id: message.id, result });
        return;
      }
      case 'popupFound':
      case 'autoconsentDone':
      case 'optOutResult':
        ipcRenderer.send(IPC_CONTENT_CONSENT_REPORT, {
          type: message.type,
          cmp: message.cmp,
          result: message.type === 'optOutResult' ? message.result : undefined,
          isCosmetic: message.type === 'autoconsentDone' ? message.isCosmetic : undefined,
        });
        return;
      default:
        return;
    }
  };

  ipcRenderer.invoke(IPC_CONTENT_CONSENT_RULES).then(
    (rules: CompactCMPRuleset | null) => {
      if (!rules) return;
      // Without a config the library asks for one ("init") and does nothing before the answer:
      // that leaves room to wire the visibility check before the first rule runs.
      consent = new AutoConsent(send, null, null);
      seeThroughOwnFilters(consent, styles);
      void consent.receiveMessageCallback({ type: 'initResp', config: CONSENT_CONFIG as Config, rules: { autoconsent: [], compact: rules } });
    },
    () => undefined,
  );
}
