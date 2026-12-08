import type { RuleError } from '@browser/shared';

/** Engine-neutral request description. `type` uses Electron/WebRequest resource type names. */
export interface EngineRequest {
  url: string;
  type: string;
  /** URL of the top-level document that caused the request. */
  sourceUrl: string;
  /** HTTP method, for rules restricted to certain methods ($method=…). Omitted = rules of that kind do not apply. */
  method?: string;
}

export interface MatchResult {
  /** `rewrite` = same request with tracking parameters removed ($removeparam). */
  action: 'allow' | 'block' | 'redirect' | 'rewrite';
  /** data: URL for `redirect`, cleaned URL for `rewrite`. */
  targetUrl?: string;
  /** An exception rule (@@) explicitly allowed this request. */
  exception: boolean;
  /** Raw text of the deciding filter – resolved lazily because it is only needed for logs. */
  describe(): string;
  /** True when the blocking filter explicitly targets documents ($document). */
  explicitDocument(): boolean;
}

export interface CosmeticResult {
  active: boolean;
  styles: string;
  scripts: string[];
  /**
   * Procedural rules (:has-text, :upward, :remove, …) in the engine's own format.
   * Opaque to the browser; interpreted by the engine-specific helper in the content script.
   */
  extended: unknown[];
}

export interface DomFeatures {
  classes: string[];
  ids: string[];
  hrefs: string[];
}

export interface EngineCounts {
  networkFilters: number;
  cosmeticFilters: number;
}

/**
 * The only surface the browser uses. A different engine (e.g. Brave's
 * adblock-rust) can be plugged in by implementing FilterEngine + EngineFactory.
 */
export interface FilterEngine {
  match(request: EngineRequest): MatchResult;
  /** Content-Security-Policy directives injected by $csp filters, if any. */
  getCspDirectives(request: EngineRequest): string | undefined;
  getInitialCosmetics(url: string, options: { styles: boolean; scriptlets: boolean }): CosmeticResult;
  getDomCosmetics(url: string, features: DomFeatures): string;
  serialize(): Uint8Array;
}

export interface CompileInput {
  /**
   * Filter list texts, already validated. Lists that are not `trusted` (added by the
   * user, or the user's own rules) may not use scriptlets that require trust – those
   * can run page-modifying code with rule-supplied content.
   */
  lists: { id: string; text: string; trusted?: boolean }[];
  /** uBlock-Origin-compatible resources (scriptlets + redirect resources) as JSON text. */
  resources?: string;
  /** Skip cosmetic filters entirely (used for classifier / security engines). */
  networkOnly?: boolean;
}

export interface CompileOutput {
  engine: FilterEngine;
  counts: EngineCounts;
  /** `rejected`: rules dropped because the list is not allowed to use them. */
  perList: Record<string, EngineCounts & { unsupported: number; rejected: number }>;
}

export interface EngineFactory {
  readonly name: string;
  readonly version: string;
  compile(input: CompileInput): CompileOutput;
  /** Throws when the bytes were produced by an incompatible engine version. */
  deserialize(bytes: Uint8Array): FilterEngine;
  /** Checks user-written rules line by line. `resources` is the scriptlet library (to recognise scriptlets that need trust). */
  validateRules(text: string, resources?: string): RuleError[];
}
