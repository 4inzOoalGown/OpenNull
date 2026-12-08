import { utilityProcess } from 'electron';
import { engineFactory, type EngineRequest, type FilterEngine } from '@browser/adblock-engine';
import {
  CUSTOM_RULES_ID, ENGINE_KINDS, FilterListManager, FilterStore, LEGACY_RESOURCES_ID, SCRIPTLET_PIN, compileEngines, computeEngineKey, fullCatalog, hasCompiledEngines,
  loadBaseline, loadScriptletLibrary, readBaselineEngine, runUpdateCycle, seedStoreFromBaseline,
  type Baseline, type CompileRequest, type FetchText, type FilterListDefinition, type ScriptletLibrary,
} from '@browser/filter-manager';
import { CompactBlocklist } from '@browser/security-engine';
import type { AdblockStatus, RuleError, Settings } from '@browser/shared';
import type { WorkerJob, WorkerResult } from './filter-worker.js';

export interface Engines {
  content: FilterEngine;
  tracker: FilterEngine;
  /** Malware / phishing rules that need a full filter engine. */
  security: FilterEngine;
  /** Plain host / URL rules of the malware and phishing lists. */
  blocklist: CompactBlocklist;
}

export interface AdblockOptions {
  /** Profile directory for lists, metadata and compiled engines. */
  dir: string;
  getSettings: () => Settings;
  fetchText: FetchText;
  onChange: () => void;
  /** Compiles in-process instead of a utility process (tests). */
  inlineCompile?: boolean;
  workerPath: string;
  scriptletLibraryPath: string;
  /** Expected hash of the scriptlet library; defaults to the value pinned at build time. */
  scriptletSha256?: string;
  /** Filter snapshot shipped with the application, if any. */
  baseline?: { manifestPath: string; dataDir: string } | null;
  /** Rule sets shipped with the application that go into the engine (YouTube module). */
  builtinLists?: () => { id: string; text: string }[];
  /** How long web requests are held when no engine is available yet (see whenReady). */
  readyTimeoutMs?: number;
  /** A compiler process that has not answered after this time is stopped (it normally needs about a second). */
  compileTimeoutMs?: number;
}

/**
 * Owns the compiled engines and the list life cycle.
 *
 * Start-up order (first match wins), all synchronous and before any window exists:
 *   1. engines cached in the profile that match the current configuration
 *   2. engines of the shipped baseline
 * If neither exists, `whenReady()` lets the request pipeline hold every web
 * request until the first engines are compiled – there is no unprotected phase.
 * Afterwards: background update → compile in a utility process → hot swap, with
 * rollback when an update cannot be compiled.
 */
export class AdblockService {
  engines: Engines | null = null;
  private readonly store: FilterStore;
  private readonly manager: FilterListManager;
  private readonly getSettings: () => Settings;
  private readonly onChange: () => void;
  private library: ScriptletLibrary | null = null;
  private baseline: Baseline | null = null;
  private source: AdblockStatus['source'] = 'none';
  private loadedKey: string | null = null;
  private updating = false;
  private rerunRequested = false;
  private lastError: string | null = null;
  private loadMs: number | null = null;
  private timer: NodeJS.Timeout | null = null;
  private customRuleErrors: RuleError[] = [];
  private readyWaiters: (() => void)[] = [];
  private readyTimer: NodeJS.Timeout | null = null;
  private gaveUp = false;

  constructor(private readonly options: AdblockOptions) {
    this.getSettings = options.getSettings;
    this.onChange = options.onChange;
    this.store = new FilterStore(options.dir);
    this.manager = new FilterListManager(this.store, options.fetchText);
    this.init();
  }

  private catalog(): FilterListDefinition[] {
    return fullCatalog(this.getSettings().adblock.customLists);
  }

  private enabledDefs(): FilterListDefinition[] {
    const enabled = new Set(this.getSettings().adblock.enabledLists);
    return this.catalog().filter((d) => enabled.has(d.id));
  }

  private compileRequest(): CompileRequest {
    return { lists: this.enabledDefs().map((d) => ({ id: d.id, category: d.category })), customRules: this.getSettings().adblock.customRules, builtin: this.options.builtinLists?.() ?? [] };
  }

  private currentKey(): string {
    return computeEngineKey(this.store, this.compileRequest(), engineFactory, this.library?.sha256 ?? null);
  }

  /** Synchronous part of the start-up; leaves `engines` set whenever that is possible without network or compilation. */
  private init(): void {
    const started = performance.now();
    // Versions before 0.2 stored a scriptlet library downloaded at runtime; it is no longer used.
    if (this.store.hasList(LEGACY_RESOURCES_ID)) this.store.removeList(LEGACY_RESOURCES_ID);
    try {
      this.library = loadScriptletLibrary(this.options.scriptletLibraryPath, this.options.scriptletSha256);
    } catch (error) {
      // Fail closed for scriptlets: without a verified library none is injected. Network and cosmetic filtering still work.
      this.lastError = `scriptlets disabled: ${error instanceof Error ? error.message : String(error)}`;
      console.error('[adblock]', this.lastError);
    }
    try {
      if (this.options.baseline) this.baseline = loadBaseline(this.options.baseline.manifestPath, this.options.baseline.dataDir);
    } catch (error) {
      console.error('[adblock] baseline ignored:', error instanceof Error ? error.message : error);
    }
    if (!this.loadFromCache()) this.loadFromBaseline();
    this.loadMs = Math.round(performance.now() - started);
  }

  /** Deserializes cached engines if they match the current configuration. */
  private loadFromCache(): boolean {
    const key = this.currentKey();
    if (!hasCompiledEngines(this.store, key)) return false;
    return this.loadEngines(key);
  }

  private setEngines(engines: Engines, source: AdblockStatus['source'], key: string | null): void {
    this.engines = engines;
    this.source = source;
    this.loadedKey = key;
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private loadEngines(key: string): boolean {
    try {
      const bytes = ENGINE_KINDS.map((kind) => this.store.readEngine(kind));
      const [content, tracker, security, blocklist] = bytes;
      if (!content || !tracker || !security || !blocklist) return false;
      this.setEngines(
        { content: engineFactory.deserialize(content), tracker: engineFactory.deserialize(tracker), security: engineFactory.deserialize(security), blocklist: CompactBlocklist.deserialize(blocklist) },
        'cache',
        key,
      );
      return true;
    } catch (error) {
      // Typically an engine format change after an application update → recompile.
      this.lastError = `cached engine unusable: ${error instanceof Error ? error.message : String(error)}`;
      return false;
    }
  }

  private loadFromBaseline(): boolean {
    const baseline = this.baseline;
    if (!baseline || baseline.manifest.engine.version !== engineFactory.version) return false;
    try {
      this.setEngines(
        {
          content: engineFactory.deserialize(readBaselineEngine(baseline, 'content')),
          tracker: engineFactory.deserialize(readBaselineEngine(baseline, 'tracker')),
          security: engineFactory.deserialize(readBaselineEngine(baseline, 'security')),
          blocklist: CompactBlocklist.deserialize(readBaselineEngine(baseline, 'blocklist')),
        },
        'baseline',
        baseline.manifest.engine.meta.key,
      );
      return true;
    } catch (error) {
      this.lastError = `shipped filters unusable: ${error instanceof Error ? error.message : String(error)}`;
      console.error('[adblock]', this.lastError);
      return false;
    }
  }

  /** True while web requests must wait: protection is switched on but no engine exists yet. */
  mustWait(): boolean {
    return this.engines === null && !this.gaveUp && this.getSettings().adblock.enabled;
  }

  /**
   * Resolves as soon as engines are available. If that takes longer than the
   * timeout (no baseline, list servers unreachable) it resolves anyway: the
   * browser stays usable and reports "not protected" instead of hanging forever.
   */
  whenReady(): Promise<void> {
    if (!this.mustWait()) return Promise.resolve();
    return new Promise((resolve) => {
      this.readyWaiters.push(resolve);
      this.readyTimer ??= setTimeout(() => {
        this.readyTimer = null;
        this.gaveUp = true;
        this.lastError ??= 'filter engine not available in time – browsing without protection';
        const waiters = this.readyWaiters;
        this.readyWaiters = [];
        for (const done of waiters) done();
        this.onChange();
      }, this.options.readyTimeoutMs ?? 20_000);
    });
  }

  /**
   * Nothing more will produce an engine right now (the update cycle ended without one): stop holding
   * requests instead of making every page wait for the full timeout. A later cycle can still succeed.
   */
  private giveUpWaiting(reason: string): void {
    if (this.engines !== null || this.gaveUp) return;
    this.gaveUp = true;
    this.lastError ??= reason;
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    for (const done of waiters) done();
  }

  /** Malware / phishing check; independent of site exceptions. */
  isDangerous(request: EngineRequest): boolean {
    const engines = this.engines;
    if (!engines) return false;
    return engines.blocklist.match(request.url) || engines.security.match(request).action === 'block';
  }

  /** Called once after start-up; continues in the background. */
  start(): void {
    this.customRuleErrors = this.validateRules(this.getSettings().adblock.customRules);
    void this.bootstrap();
    this.timer = setInterval(() => {
      if (this.getSettings().adblock.autoUpdateLists) void this.refresh({ download: true, force: false });
    }, 60 * 60 * 1000);
    this.timer.unref();
  }

  private async bootstrap(): Promise<void> {
    if (this.baseline) {
      try {
        // First start: the shipped lists become the profile's lists, so later updates are incremental.
        await seedStoreFromBaseline(this.store, this.baseline, { onlyMissing: true, request: this.compileRequest(), factory: engineFactory, scriptletsSha256: this.library?.sha256 ?? null });
      } catch (error) {
        this.lastError = `shipped filters unusable: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    const missing = this.enabledDefs().some((d) => !this.store.hasList(d.id));
    await this.refresh({ download: missing || this.getSettings().adblock.autoUpdateLists, force: false });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.readyTimer) clearTimeout(this.readyTimer);
  }

  /** Settings that feed the engine changed (lists toggled, user rules edited). */
  onSettingsChanged(): void {
    this.customRuleErrors = this.validateRules(this.getSettings().adblock.customRules);
    const missing = this.enabledDefs().some((d) => !this.store.hasList(d.id));
    if (missing || this.loadedKey !== this.currentKey()) void this.refresh({ download: missing, force: false });
    for (const id of Object.keys(this.store.readMeta().lists)) {
      if (id.startsWith('custom-') && !this.catalog().some((d) => d.id === id)) this.store.removeList(id);
    }
  }

  async refresh(options: { download: boolean; force: boolean }): Promise<void> {
    if (this.updating) {
      this.rerunRequested = true;
      return;
    }
    this.updating = true;
    this.onChange();
    try {
      const request = this.compileRequest();
      const result = await runUpdateCycle({
        store: this.store,
        manager: this.manager,
        defs: this.enabledDefs(),
        request,
        factory: engineFactory,
        scriptletsSha256: this.library?.sha256 ?? null,
        compile: (r) => this.compile(r),
        download: options.download,
        force: options.force,
        maxAgeHours: this.getSettings().adblock.updateIntervalHours,
      });
      this.lastError = result.error;
      // Whatever the store now holds for the current configuration becomes active (after a rollback: the previous engines).
      let key = this.currentKey();
      if (hasCompiledEngines(this.store, key) && this.loadedKey !== key && !this.loadEngines(key)) {
        // The files exist and claim to be current, but cannot be read (damaged cache, e.g. after a
        // crash while writing or a disk problem). Throw them away and build them again – otherwise
        // every start would find the same unusable files and never get past them.
        this.store.clearEngines();
        const repair = await runUpdateCycle({
          store: this.store, manager: this.manager, defs: this.enabledDefs(), request, factory: engineFactory, scriptletsSha256: this.library?.sha256 ?? null,
          compile: (r) => this.compile(r), download: false, force: false, maxAgeHours: this.getSettings().adblock.updateIntervalHours,
        });
        key = this.currentKey();
        this.lastError = repair.error ?? (hasCompiledEngines(this.store, key) && this.loadEngines(key) ? null : 'filter engine could not be rebuilt');
      } else if (hasCompiledEngines(this.store, key) && this.loadedKey === key) {
        this.source = 'cache';
      }
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
    } finally {
      this.updating = false;
      if (!this.rerunRequested) this.giveUpWaiting('no filter engine could be built – browsing without ad blocking until the next successful update');
      this.onChange();
      if (this.rerunRequested) {
        this.rerunRequested = false;
        void this.refresh({ download: false, force: false });
      }
    }
  }

  private compile(request: CompileRequest): Promise<void> {
    // Lists are enabled but not a single one could be obtained: an engine without rules would
    // look like working protection. Stay "not ready" and say so instead.
    if (request.lists.length > 0 && !request.lists.some((l) => this.store.hasList(l.id))) {
      return Promise.reject(new Error('no filter list available (download failed and nothing is cached)'));
    }
    if (this.options.inlineCompile) {
      return Promise.resolve().then(() => {
        compileEngines(this.store, request, engineFactory, this.library);
      });
    }
    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(this.options.workerPath, [], { serviceName: 'Filter Compiler' });
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        child.kill();
        if (error) reject(error);
        else resolve();
      };
      // A compiler that hangs (it should need about a second) must not block every later update.
      const watchdog = setTimeout(() => finish(new Error('filter compiler did not answer in time and was stopped')), this.options.compileTimeoutMs ?? 120_000);
      child.on('message', (result: WorkerResult) => finish(result.ok ? undefined : new Error(result.error)));
      child.on('exit', (code) => finish(new Error(`filter compiler exited unexpectedly (${code})`)));
      child.once('spawn', () =>
        child.postMessage({
          dir: this.store.dir,
          request,
          scriptlets: this.library ? { path: this.options.scriptletLibraryPath, sha256: this.library.sha256 } : null,
        } satisfies WorkerJob),
      );
    });
  }

  importListFile(id: string, text: string): void {
    this.manager.importText(id, text);
  }

  async restorePrevious(id: string): Promise<boolean> {
    if (!this.manager.restorePrevious(id)) return false;
    await this.refresh({ download: false, force: false });
    return true;
  }

  hasBaseline(): boolean {
    return this.baseline !== null;
  }

  /**
   * Puts every shipped list back to the version that came with the application
   * (the replaced versions remain available for "restore previous"). Returns false without a baseline.
   */
  async resetToBaseline(): Promise<boolean> {
    if (!this.baseline) return false;
    await seedStoreFromBaseline(this.store, this.baseline, { onlyMissing: false, request: this.compileRequest(), factory: engineFactory, scriptletsSha256: this.library?.sha256 ?? null });
    await this.refresh({ download: false, force: false });
    return true;
  }

  validateRules(text: string): RuleError[] {
    return engineFactory.validateRules(text, this.library?.text);
  }

  engineMemoryKb(): number {
    return Math.round(this.store.engineBytes() / 1024);
  }

  status(): AdblockStatus {
    const meta = this.store.readMeta();
    const settings = this.getSettings();
    const engineMeta = this.source === 'baseline' ? (this.baseline?.manifest.engine.meta ?? meta.engine) : meta.engine;
    return {
      ready: this.engines !== null,
      updating: this.updating,
      lastUpdate: meta.lastUpdate,
      lastError: this.lastError,
      engineName: engineFactory.name,
      engineVersion: engineFactory.version,
      networkFilters: engineMeta?.networkFilters ?? 0,
      cosmeticFilters: engineMeta?.cosmeticFilters ?? 0,
      lists: this.manager.status(this.catalog(), settings.adblock.enabledLists),
      customRuleErrors: this.customRuleErrors,
      compileMs: engineMeta?.compileMs ?? null,
      loadMs: this.loadMs,
      source: this.source,
      baselineDate: this.baseline?.manifest.createdAt ?? null,
      scriptlets: this.library ? { uboTag: SCRIPTLET_PIN.uboTag, sha256: this.library.sha256, count: SCRIPTLET_PIN.scriptlets } : null,
    };
  }
}

export { CUSTOM_RULES_ID };
