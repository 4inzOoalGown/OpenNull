import { utilityProcess } from 'electron';
import { engineFactory, type FilterEngine } from '@browser/adblock-engine';
import {
  CUSTOM_RULES_ID, FilterListManager, FilterStore, computeEngineKey, fullCatalog, hasCompiledEngines,
  type CompileRequest, type FetchText, type FilterListDefinition,
} from '@browser/filter-manager';
import type { AdblockStatus, RuleError, Settings } from '@browser/shared';
import { PATHS } from './paths.js';
import type { WorkerJob, WorkerResult } from './filter-worker.js';

export interface Engines {
  content: FilterEngine;
  tracker: FilterEngine;
  security: FilterEngine;
}

/**
 * Owns the compiled engines and the list life cycle:
 * startup load from cache → background update → compile in a utility process → hot swap.
 */
export class AdblockService {
  engines: Engines | null = null;
  private readonly store: FilterStore;
  private readonly manager: FilterListManager;
  private updating = false;
  private rerunRequested = false;
  private lastError: string | null = null;
  private loadMs: number | null = null;
  private timer: NodeJS.Timeout | null = null;
  private customRuleErrors: RuleError[] = [];

  constructor(
    dir: string,
    private readonly getSettings: () => Settings,
    fetchText: FetchText,
    private readonly onChange: () => void,
    /** Compiles in-process instead of a utility process (tests). */
    private readonly inlineCompile = false,
  ) {
    this.store = new FilterStore(dir);
    this.manager = new FilterListManager(this.store, fetchText);
  }

  private catalog(): FilterListDefinition[] {
    return fullCatalog(this.getSettings().adblock.customLists);
  }

  private enabledDefs(): FilterListDefinition[] {
    const enabled = new Set(this.getSettings().adblock.enabledLists);
    return this.catalog().filter((d) => enabled.has(d.id));
  }

  private compileRequest(): CompileRequest {
    return { lists: this.enabledDefs().map((d) => ({ id: d.id, category: d.category })), customRules: this.getSettings().adblock.customRules };
  }

  /** Synchronous and fast: deserializes cached engines if they match the current configuration. */
  loadFromCache(): boolean {
    const key = computeEngineKey(this.store, this.compileRequest(), engineFactory);
    if (!hasCompiledEngines(this.store, key)) return false;
    return this.loadEngines();
  }

  private loadEngines(): boolean {
    const started = performance.now();
    try {
      const content = this.store.readEngine('content');
      const tracker = this.store.readEngine('tracker');
      const security = this.store.readEngine('security');
      if (!content || !tracker || !security) return false;
      this.engines = { content: engineFactory.deserialize(content), tracker: engineFactory.deserialize(tracker), security: engineFactory.deserialize(security) };
      this.loadMs = Math.round(performance.now() - started);
      return true;
    } catch (error) {
      // Typically an engine format change after an application update → recompile.
      this.lastError = `cached engine unusable: ${error instanceof Error ? error.message : String(error)}`;
      return false;
    }
  }

  /** Called once at startup and then periodically. */
  start(): void {
    this.customRuleErrors = engineFactory.validateRules(this.getSettings().adblock.customRules);
    const missing = this.enabledDefs().some((d) => !this.store.hasList(d.id));
    if (!this.engines || missing) void this.refresh({ download: true, force: false });
    else if (this.getSettings().adblock.autoUpdateLists) void this.refresh({ download: true, force: false });
    this.timer = setInterval(() => {
      if (this.getSettings().adblock.autoUpdateLists) void this.refresh({ download: true, force: false });
    }, 60 * 60 * 1000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Settings that feed the engine changed (lists toggled, user rules edited). */
  onSettingsChanged(): void {
    this.customRuleErrors = engineFactory.validateRules(this.getSettings().adblock.customRules);
    const key = computeEngineKey(this.store, this.compileRequest(), engineFactory);
    const missing = this.enabledDefs().some((d) => !this.store.hasList(d.id));
    if (missing || this.store.readMeta().engine?.key !== key) void this.refresh({ download: missing, force: false });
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
      if (options.download) {
        const settings = this.getSettings();
        const result = await this.manager.updateAll(this.enabledDefs(), { force: options.force, maxAgeHours: settings.adblock.updateIntervalHours });
        this.lastError = result.failed.length ? `update failed for: ${result.failed.join(', ')}` : null;
      }
      const request = this.compileRequest();
      const key = computeEngineKey(this.store, request, engineFactory);
      if (!hasCompiledEngines(this.store, key)) await this.compile(request);
      if (!this.engines || this.store.readMeta().engine?.key === key) this.loadEngines();
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
    } finally {
      this.updating = false;
      this.onChange();
      if (this.rerunRequested) {
        this.rerunRequested = false;
        void this.refresh({ download: false, force: false });
      }
    }
  }

  private compile(request: CompileRequest): Promise<void> {
    if (this.inlineCompile) {
      return import('@browser/filter-manager').then(({ compileEngines }) => {
        compileEngines(this.store, request, engineFactory);
      });
    }
    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(PATHS.filterWorker, [], { serviceName: 'Filter Compiler' });
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        child.kill();
        if (error) reject(error);
        else resolve();
      };
      child.on('message', (result: WorkerResult) => finish(result.ok ? undefined : new Error(result.error)));
      child.on('exit', (code) => finish(new Error(`filter compiler exited unexpectedly (${code})`)));
      child.once('spawn', () => child.postMessage({ dir: this.store.dir, request } satisfies WorkerJob));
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

  validateRules(text: string): RuleError[] {
    return engineFactory.validateRules(text);
  }

  engineMemoryKb(): number {
    return Math.round(this.store.engineBytes() / 1024);
  }

  status(): AdblockStatus {
    const meta = this.store.readMeta();
    const settings = this.getSettings();
    return {
      ready: this.engines !== null,
      updating: this.updating,
      lastUpdate: meta.lastUpdate,
      lastError: this.lastError,
      engineName: engineFactory.name,
      engineVersion: engineFactory.version,
      networkFilters: meta.engine?.networkFilters ?? 0,
      cosmeticFilters: meta.engine?.cosmeticFilters ?? 0,
      lists: this.manager.status(this.catalog(), settings.adblock.enabledLists),
      customRuleErrors: this.customRuleErrors,
      compileMs: meta.engine?.compileMs ?? null,
      loadMs: this.loadMs,
    };
  }
}

export { CUSTOM_RULES_ID };
