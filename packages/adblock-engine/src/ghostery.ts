import { FiltersEngine, Request, parseFilters, detectFilterType, ENGINE_VERSION, type RequestType, type NetworkFilter, type CosmeticFilter } from '@ghostery/adblocker';
import { parse as parseDomain } from 'tldts';
import type { RuleError } from '@browser/shared';
import type { CompileInput, CompileOutput, CosmeticResult, DomFeatures, EngineFactory, EngineRequest, FilterEngine, MatchResult } from './types.js';

/** Numeric values of Ghostery's FilterType const enum (not importable with verbatimModuleSyntax). */
const FILTER_NETWORK = 1;
const FILTER_COSMETIC = 2;

const ALLOW: MatchResult = { action: 'allow', exception: false, describe: () => '', explicitDocument: () => false };
const DOCUMENT_OPTION = /\$(?:.*,)?(?:document|doc)(?:,|$)/;

/** Preprocessor environment for `!#if` blocks in uBlock/AdGuard style lists. */
const ENV = new Map<string, boolean>([
  ['ext_ghostery', true],
  ['ext_ublock', false],
  ['ext_abp', false],
  ['ext_ubol', false],
  ['adguard', false],
  ['env_chromium', true],
  ['env_firefox', false],
  ['env_edge', false],
  ['env_safari', false],
  ['env_mobile', false],
  ['env_mv3', false],
  ['cap_html_filtering', false],
  ['cap_user_stylesheet', true],
  ['false', false],
]);

const ENGINE_CONFIG = {
  enableHtmlFiltering: false,
  loadPreprocessors: true,
  loadExtendedSelectors: true,
  enableMutationObserver: true,
  guessRequestTypeFromUrl: false,
} as const;

const STRICT_DECODE = '.map((a) => decodeURIComponent(a))';
const TOLERANT_DECODE = '.map((a) => { try { return decodeURIComponent(a); } catch (e) { return a; } })';

/**
 * The engine passes scriptlet arguments through decodeURIComponent. An argument
 * with a literal "%" (common in regular expressions) makes that call throw and
 * the whole scriptlet is lost. Keep such arguments as they are instead.
 */
function tolerantArguments(script: string): string {
  const index = script.lastIndexOf(STRICT_DECODE);
  return index === -1 ? script : script.slice(0, index) + TOLERANT_DECODE + script.slice(index + STRICT_DECODE.length);
}

function toRequest(request: EngineRequest): Request {
  return Request.fromRawDetails({ url: request.url, type: request.type as RequestType, sourceUrl: request.sourceUrl });
}

class GhosteryEngine implements FilterEngine {
  constructor(private readonly engine: FiltersEngine) {}

  match(request: EngineRequest): MatchResult {
    const result = this.engine.match(toRequest(request));
    if (result.redirect) {
      const filter = result.filter;
      return { action: 'redirect', targetUrl: result.redirect.dataUrl, exception: false, describe: () => filter?.toString() ?? '', explicitDocument: () => false };
    }
    if (result.match) {
      const filter = result.filter;
      return {
        action: 'block',
        exception: false,
        describe: () => filter?.toString() ?? '',
        explicitDocument: () => (filter ? DOCUMENT_OPTION.test(filter.toString()) : false),
      };
    }
    if (result.rewrite?.url && result.rewrite.url !== request.url) {
      return { action: 'rewrite', targetUrl: result.rewrite.url, exception: false, describe: () => '$removeparam', explicitDocument: () => false };
    }
    if (result.exception) {
      const exception = result.exception;
      return { action: 'allow', exception: true, describe: () => exception.toString(), explicitDocument: () => false };
    }
    return ALLOW;
  }

  getCspDirectives(request: EngineRequest): string | undefined {
    return this.engine.getCSPDirectives(toRequest(request));
  }

  getInitialCosmetics(url: string, options: { styles: boolean; scriptlets: boolean }): CosmeticResult {
    const { hostname, domain } = parseDomain(url);
    if (!hostname) return { active: false, styles: '', scripts: [], extended: [] };
    const result = this.engine.getCosmeticsFilters({
      url,
      hostname,
      domain: domain ?? '',
      getBaseRules: options.styles,
      getRulesFromHostname: options.styles || options.scriptlets,
      getInjectionRules: options.scriptlets,
      getExtendedRules: options.styles,
      getRulesFromDOM: false,
    });
    // When only scriptlets were requested, hostname rules still produce styles – drop them.
    return { active: result.active, styles: options.styles ? result.styles : '', scripts: options.scriptlets ? result.scripts.map(tolerantArguments) : [], extended: options.styles ? result.extended : [] };
  }

  getDomCosmetics(url: string, features: DomFeatures): string {
    const { hostname, domain } = parseDomain(url);
    if (!hostname) return '';
    const result = this.engine.getCosmeticsFilters({
      url,
      hostname,
      domain: domain ?? '',
      classes: features.classes,
      ids: features.ids,
      hrefs: features.hrefs,
      getBaseRules: false,
      getRulesFromHostname: false,
      getInjectionRules: false,
      getExtendedRules: false,
      getRulesFromDOM: true,
    });
    return result.active ? result.styles : '';
  }

  serialize(): Uint8Array {
    return this.engine.serialize();
  }
}

export const ghosteryFactory: EngineFactory = {
  name: 'Ghostery Adblocker',
  // Part of the cache key: change it whenever the engine configuration changes.
  version: `2.x (format ${ENGINE_VERSION}, extended selectors)`,

  compile(input: CompileInput): CompileOutput {
    const config = { ...ENGINE_CONFIG, loadCosmeticFilters: !input.networkOnly, loadGenericCosmeticsFilters: !input.networkOnly };
    const network: NetworkFilter[] = [];
    const cosmetic: CosmeticFilter[] = [];
    const preprocessors = [];
    const perList: CompileOutput['perList'] = {};
    for (const list of input.lists) {
      const parsed = parseFilters(list.text, config);
      perList[list.id] = { networkFilters: parsed.networkFilters.length, cosmeticFilters: parsed.cosmeticFilters.length, unsupported: parsed.notSupportedFilters.length };
      for (const f of parsed.networkFilters) network.push(f);
      for (const f of parsed.cosmeticFilters) cosmetic.push(f);
      for (const p of parsed.preprocessors) preprocessors.push(p);
    }
    const engine = new FiltersEngine({ networkFilters: network, cosmeticFilters: cosmetic, preprocessors, config });
    engine.updateEnv(ENV);
    if (input.resources) engine.updateResources(input.resources, String(input.resources.length));
    return { engine: new GhosteryEngine(engine), counts: { networkFilters: network.length, cosmeticFilters: cosmetic.length }, perList };
  },

  deserialize(bytes: Uint8Array): FilterEngine {
    return new GhosteryEngine(FiltersEngine.deserialize(bytes));
  },

  validateRules(text: string): RuleError[] {
    const errors: RuleError[] = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length && errors.length < 200; i++) {
      const line = lines[i]!.trim();
      if (line === '' || line.startsWith('!') || (line.startsWith('#') && !line.startsWith('##') && !line.startsWith('#@#') && !line.startsWith('#?#'))) continue;
      if (line.length > 4000) {
        errors.push({ line: i + 1, text: line.slice(0, 80), reason: 'too-long' });
        continue;
      }
      const type = detectFilterType(line);
      if ((type as number) !== FILTER_NETWORK && (type as number) !== FILTER_COSMETIC) {
        errors.push({ line: i + 1, text: line.slice(0, 200), reason: 'unsupported-syntax' });
        continue;
      }
      const parsed = parseFilters(line, ENGINE_CONFIG);
      if (parsed.networkFilters.length + parsed.cosmeticFilters.length === 0) {
        errors.push({ line: i + 1, text: line.slice(0, 200), reason: 'unsupported-option' });
      }
    }
    return errors;
  },
};
