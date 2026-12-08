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

/**
 * Names (with and without ".js", including aliases) of scriptlets that may only be used by trusted lists.
 * Anything called "trusted-…" is treated as such even when the library does not know it.
 */
function trustRequiringScriptlets(resources: string | undefined): Set<string> {
  const names = new Set<string>();
  if (!resources) return names;
  try {
    const parsed = JSON.parse(resources) as { scriptlets?: { name?: unknown; aliases?: unknown; requiresTrust?: unknown }[] };
    for (const scriptlet of parsed.scriptlets ?? []) {
      if (scriptlet.requiresTrust !== true || typeof scriptlet.name !== 'string') continue;
      for (const name of [scriptlet.name, ...(Array.isArray(scriptlet.aliases) ? scriptlet.aliases : [])]) {
        if (typeof name === 'string') names.add(name.replace(/\.js$/, ''));
      }
    }
  } catch {
    /* an unreadable library yields no scriptlets at all */
  }
  return names;
}

function needsTrust(filter: CosmeticFilter, trustNames: Set<string>): boolean {
  if (!filter.isScriptInject()) return false;
  const name = filter.parseScript()?.name.trim().replace(/\.js$/, '');
  // A scriptlet rule that cannot be parsed is not worth the risk in an untrusted list.
  if (!name) return true;
  // A backtick in an argument could break out of the generated script (see hasWellFormedArguments).
  if (filter.toString().includes('`')) return true;
  return name.startsWith('trusted-') || trustNames.has(name);
}

function toRequest(request: EngineRequest): Request {
  return Request.fromRawDetails({ url: request.url, type: request.type as RequestType, sourceUrl: request.sourceUrl });
}

// ---------------------------------------------------------------------------------------------
// Scriptlet arguments must stay data
//
// The engine builds the injected script by placing each argument of a rule between backticks
// (a JavaScript template literal). It escapes "$", "{", "\" and others – but not the backtick
// itself. An argument that contains a backtick therefore ends the literal early, and what
// follows runs as code in the page:   +js(set-constant, a`,Function`…```,`b, 1)
// That would let ANY list run arbitrary script on the pages it names, without needing one of
// the scriptlets reserved for trusted lists. Two independent guards close this:
//   1. rules of untrusted lists whose scriptlet arguments contain a backtick are rejected at compile time;
//   2. every generated script is checked right before use: its argument list must consist of
//      nothing but complete template literals. Anything else is dropped, whatever list it came from.

const ARGUMENTS_START = ')(...[';
const ARGUMENTS_END = '].filter(';
/** One or more template literals separated by commas; inside: no raw backtick, no raw "$", backslash only as an escape. */
const ONLY_TEMPLATE_LITERALS = /^`(?:[^`\\$]|\\[\s\S])*`(?:,`(?:[^`\\$]|\\[\s\S])*`)*$/;

export function hasWellFormedArguments(script: string): boolean {
  const start = script.lastIndexOf(ARGUMENTS_START);
  // Redirect resources used as scriptlets have no argument list at all.
  if (start === -1) return !script.includes('{{1}}');
  const end = script.indexOf(ARGUMENTS_END, start);
  if (end === -1) return false;
  return ONLY_TEMPLATE_LITERALS.test(script.slice(start + ARGUMENTS_START.length, end));
}

type EngineMatch = ReturnType<FiltersEngine['match']>;

function toResult(result: EngineMatch, request: EngineRequest): MatchResult {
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

// ---------------------------------------------------------------------------------------------
// $method=… rules
//
// The engine itself rejects network rules with a "method" option. uBlock Origin's lists use it,
// among others for YouTube (GET requests for video data that only advertising uses). Such rules
// are taken out before parsing, stripped of the option and compiled into one small engine per
// HTTP method; a request is checked against the main engine and the engine of its method.

const HTTP_METHODS = ['connect', 'delete', 'get', 'head', 'options', 'patch', 'post', 'put'] as const;
const METHOD_OPTION = /(^|,)method=([a-z|~]+)(?=,|$)/i;
const CONTAINER_MAGIC = 0x31584d4f; // "OMX1"

/** Evaluates a "!#if" condition (identifiers, !, &&, ||, parentheses). Unknown names are false. */
export function preprocessorConditionHolds(expression: string, env: ReadonlyMap<string, boolean>): boolean {
  const tokens = expression.match(/[A-Za-z0-9_]+|&&|\|\||!|\(|\)/g) ?? [];
  let position = 0;
  const primary = (): boolean => {
    const token = tokens[position++];
    if (token === '!') return !primary();
    if (token === '(') {
      const value = or();
      position++; // ")"
      return value;
    }
    return token !== undefined && env.get(token) === true;
  };
  const and = (): boolean => {
    let value = primary();
    while (tokens[position] === '&&') {
      position++;
      const right = primary();
      value = value && right;
    }
    return value;
  };
  const or = (): boolean => {
    let value = and();
    while (tokens[position] === '||') {
      position++;
      const right = and();
      value = value || right;
    }
    return value;
  };
  return or();
}

/**
 * Finds network rules with a method option that become valid rules once the option is removed.
 * Returns them grouped by the methods they apply to.
 */
function extractMethodRules(text: string, config: Parameters<typeof parseFilters>[1]): { byMethod: Map<string, string[]>; count: number } {
  const byMethod = new Map<string, string[]>();
  let count = 0;
  if (!text.includes('method=')) return { byMethod, count };
  const active: boolean[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('!#if ')) {
      active.push(preprocessorConditionHolds(line.slice(5), ENV));
      continue;
    }
    if (line.startsWith('!#else')) {
      if (active.length) active[active.length - 1] = !active[active.length - 1];
      continue;
    }
    if (line.startsWith('!#endif')) {
      active.pop();
      continue;
    }
    if (line === '' || line.startsWith('!') || !line.includes('method=') || active.includes(false)) continue;
    if (line.includes('##') || line.includes('#@#') || line.includes('#?#')) continue;
    const dollar = line.lastIndexOf('$');
    if (dollar === -1) continue;
    const options = line.slice(dollar + 1);
    const found = METHOD_OPTION.exec(options);
    if (!found) continue;
    const listed = found[2]!.toLowerCase().split('|').filter(Boolean);
    const negated = listed.filter((m) => m.startsWith('~')).map((m) => m.slice(1));
    const methods = negated.length ? HTTP_METHODS.filter((m) => !negated.includes(m)) : listed.filter((m) => (HTTP_METHODS as readonly string[]).includes(m));
    if (methods.length === 0) continue;
    const rest = (options.slice(0, found.index) + options.slice(found.index + found[0].length)).replace(/^,/, '');
    const stripped = rest ? `${line.slice(0, dollar)}$${rest}` : line.slice(0, dollar);
    // Only when everything else about the rule is understood.
    if (parseFilters(stripped, config).networkFilters.length !== 1) continue;
    count += 1;
    for (const method of methods) {
      const list = byMethod.get(method) ?? [];
      list.push(stripped);
      byMethod.set(method, list);
    }
  }
  return { byMethod, count };
}

class GhosteryEngine implements FilterEngine {
  constructor(private readonly engine: FiltersEngine, private readonly methodEngines: Map<string, FiltersEngine> = new Map()) {}

  match(request: EngineRequest): MatchResult {
    const raw = toRequest(request);
    const main = this.engine.match(raw);
    const byMethod = request.method ? this.methodEngines.get(request.method.toLowerCase()) : undefined;
    if (!byMethod || main.exception) return toResult(main, request);
    // An exception for this method lifts a block, whichever engine the block comes from. (The engine
    // only reports exceptions for its own blocks, so the exception bucket is asked directly.)
    const lifted = byMethod.exceptions.match(raw);
    const specific = byMethod.match(raw);
    if (lifted && (main.match || main.redirect || specific.match || specific.redirect)) {
      return { action: 'allow', exception: true, describe: () => lifted.toString(), explicitDocument: () => false };
    }
    if (main.match || main.redirect) return toResult(main, request);
    if (specific.match || specific.redirect) {
      // A general exception (one without a method) also covers rules that only apply to this method.
      const general = this.engine.exceptions.match(raw);
      if (general) return { action: 'allow', exception: true, describe: () => general.toString(), explicitDocument: () => false };
      return toResult(specific, request);
    }
    return toResult(main, request);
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
    return {
      active: result.active,
      styles: options.styles ? result.styles : '',
      // The same scriptlet with the same arguments often comes from several lists (and from the built-in
      // YouTube module); the engine returns one script per rule. Running an identical script twice only
      // adds a second wrapper around the same function, so each distinct script is injected once.
      scripts: options.scriptlets ? [...new Set(result.scripts.filter(hasWellFormedArguments).map(tolerantArguments))] : [],
      extended: options.styles ? result.extended : [],
    };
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

  /** Layout: magic, length of the main engine, main engine, then (method name, engine) pairs. */
  serialize(): Uint8Array {
    const main = this.engine.serialize();
    const parts = [...this.methodEngines].map(([method, engine]) => ({ name: Buffer.from(method, 'ascii'), bytes: engine.serialize() }));
    const total = 4 + 4 + main.byteLength + 1 + parts.reduce((sum, p) => sum + 1 + p.name.byteLength + 4 + p.bytes.byteLength, 0);
    const out = Buffer.alloc(total);
    let offset = out.writeUInt32LE(CONTAINER_MAGIC, 0);
    offset = out.writeUInt32LE(main.byteLength, offset);
    out.set(main, offset);
    offset += main.byteLength;
    offset = out.writeUInt8(parts.length, offset);
    for (const part of parts) {
      offset = out.writeUInt8(part.name.byteLength, offset);
      out.set(part.name, offset);
      offset += part.name.byteLength;
      offset = out.writeUInt32LE(part.bytes.byteLength, offset);
      out.set(part.bytes, offset);
      offset += part.bytes.byteLength;
    }
    return out;
  }

  static deserialize(bytes: Uint8Array): GhosteryEngine {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (buffer.byteLength < 9 || buffer.readUInt32LE(0) !== CONTAINER_MAGIC) throw new Error('engine data has an unknown layout');
    const take = (offset: number, length: number): Uint8Array => {
      if (length < 0 || offset + length > buffer.byteLength) throw new Error('engine data is truncated');
      // A copy with its own, aligned buffer.
      return new Uint8Array(buffer.subarray(offset, offset + length));
    };
    const mainLength = buffer.readUInt32LE(4);
    const engine = FiltersEngine.deserialize(take(8, mainLength));
    let offset = 8 + mainLength;
    const count = buffer.readUInt8(offset);
    offset += 1;
    const methodEngines = new Map<string, FiltersEngine>();
    for (let i = 0; i < count; i++) {
      const nameLength = buffer.readUInt8(offset);
      const name = Buffer.from(take(offset + 1, nameLength)).toString('ascii');
      offset += 1 + nameLength;
      const length = buffer.readUInt32LE(offset);
      if (!(HTTP_METHODS as readonly string[]).includes(name)) throw new Error('engine data names an unknown method');
      methodEngines.set(name, FiltersEngine.deserialize(take(offset + 4, length)));
      offset += 4 + length;
    }
    return new GhosteryEngine(engine, methodEngines);
  }
}

export const ghosteryFactory: EngineFactory = {
  name: 'Ghostery Adblocker',
  // Part of the cache key: change it whenever the engine configuration changes.
  version: `2.x (format ${ENGINE_VERSION}, extended selectors, trust levels, method rules)`,

  compile(input: CompileInput): CompileOutput {
    const config = { ...ENGINE_CONFIG, loadCosmeticFilters: !input.networkOnly, loadGenericCosmeticsFilters: !input.networkOnly };
    const network: NetworkFilter[] = [];
    const cosmetic: CosmeticFilter[] = [];
    const preprocessors = [];
    const perList: CompileOutput['perList'] = {};
    const trustNames = trustRequiringScriptlets(input.resources);
    const methodRules = new Map<string, string[]>();
    let methodRuleCount = 0;
    for (const list of input.lists) {
      const parsed = parseFilters(list.text, config);
      const accepted = list.trusted === false ? parsed.cosmeticFilters.filter((f) => !needsTrust(f, trustNames)) : parsed.cosmeticFilters;
      const withMethod = extractMethodRules(list.text, config);
      methodRuleCount += withMethod.count;
      for (const [method, rules] of withMethod.byMethod) {
        const all = methodRules.get(method) ?? [];
        for (const rule of rules) all.push(rule);
        methodRules.set(method, all);
      }
      perList[list.id] = {
        networkFilters: parsed.networkFilters.length + withMethod.count, cosmeticFilters: accepted.length, unsupported: Math.max(0, parsed.notSupportedFilters.length - withMethod.count),
        rejected: parsed.cosmeticFilters.length - accepted.length,
      };
      for (const f of parsed.networkFilters) network.push(f);
      for (const f of accepted) cosmetic.push(f);
      for (const p of parsed.preprocessors) preprocessors.push(p);
    }
    const engine = new FiltersEngine({ networkFilters: network, cosmeticFilters: cosmetic, preprocessors, config });
    engine.updateEnv(ENV);
    if (input.resources) engine.updateResources(input.resources, String(input.resources.length));
    const methodEngines = new Map<string, FiltersEngine>();
    const methodConfig = { ...ENGINE_CONFIG, loadCosmeticFilters: false, loadGenericCosmeticsFilters: false };
    for (const [method, rules] of methodRules) {
      const specific = FiltersEngine.parse(rules.join('\n'), methodConfig);
      specific.updateEnv(ENV);
      if (input.resources) specific.updateResources(input.resources, String(input.resources.length));
      methodEngines.set(method, specific);
    }
    return { engine: new GhosteryEngine(engine, methodEngines), counts: { networkFilters: network.length + methodRuleCount, cosmeticFilters: cosmetic.length }, perList };
  },

  deserialize(bytes: Uint8Array): FilterEngine {
    return GhosteryEngine.deserialize(bytes);
  },

  validateRules(text: string, resources?: string): RuleError[] {
    const errors: RuleError[] = [];
    const trustNames = trustRequiringScriptlets(resources);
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
      } else if (parsed.cosmeticFilters.some((f) => needsTrust(f, trustNames))) {
        // Own rules are not a trusted source: these scriptlets would be dropped at compile time.
        errors.push({ line: i + 1, text: line.slice(0, 200), reason: 'requires-trust' });
      }
    }
    return errors;
  },
};
