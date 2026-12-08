import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { FiltersEngine, parseFilters } from '@ghostery/adblocker';
import { describe, expect, it } from 'vitest';
import { engineFactory, hasWellFormedArguments } from '@browser/adblock-engine';

/**
 * SEC-001: a scriptlet argument must never become code.
 *
 * The underlying engine places rule arguments between backticks without escaping
 * backticks. This file shows that the flaw is real (first test, against the raw
 * engine, executed in an isolated VM context) and that this browser never
 * injects such a script (remaining tests, against the adapter the browser uses).
 */
const library = readFileSync(join(process.cwd(), 'apps', 'desktop', 'assets', 'scriptlets', 'resources.json'), 'utf8');
const PAGE = 'https://victim.example/';
// Arguments: "a`" , "Function`globalThis.__pwned=1```" , "`b" – joined by the engine into:  `a`,Function`…```,`b`
const ATTACK = 'victim.example##+js(set-constant, a`\\,Function`globalThis.__pwned=1```\\,`b, 1)';
const ARGUMENTS = (script: string) => script.slice(script.lastIndexOf(')(...[') + 6, script.indexOf('].filter(', script.lastIndexOf(')(...[')));

describe('scriptlet arguments cannot break out of the generated script', () => {
  it('the raw engine is vulnerable: a crafted argument runs as code', () => {
    const config = { loadExtendedSelectors: true };
    const raw = new FiltersEngine({ config });
    raw.updateResources(library, String(library.length));
    const filter = parseFilters(ATTACK, config).cosmeticFilters[0]!;
    const script = filter.getScript((name) => raw.resources.getScriptlet(name))!;
    expect(script).toBeDefined();
    expect(hasWellFormedArguments(script)).toBe(false);
    // Evaluate only the argument list, in a throw-away context: the "argument" executes.
    const sandbox: { __pwned?: number } = {};
    runInNewContext(`[${ARGUMENTS(script)}]`, sandbox);
    expect(sandbox.__pwned).toBe(1);
  });

  it('a list the user added cannot use it: the rule is rejected when the list is compiled', () => {
    const { engine, perList } = engineFactory.compile({ lists: [{ id: 'custom', text: `${ATTACK}\nvictim.example##+js(set-constant, harmless, 1)`, trusted: false }], resources: library });
    expect(perList.custom!.rejected).toBe(1);
    const { scripts } = engine.getInitialCosmetics(PAGE, { styles: false, scriptlets: true });
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('harmless');
    expect(scripts.join('\n')).not.toContain('__pwned');
  });

  it('even a built-in list cannot use it: the generated script is dropped before injection', () => {
    const { engine } = engineFactory.compile({ lists: [{ id: 'builtin', text: `${ATTACK}\nvictim.example##+js(set-constant, harmless, 1)`, trusted: true }], resources: library });
    const { scripts } = engine.getInitialCosmetics(PAGE, { styles: false, scriptlets: true });
    expect(scripts).toHaveLength(1);
    expect(scripts.join('\n')).not.toContain('__pwned');
    // The same holds after the engine went through the on-disk cache.
    const restored = engineFactory.deserialize(engine.serialize());
    expect(restored.getInitialCosmetics(PAGE, { styles: false, scriptlets: true }).scripts.join('\n')).not.toContain('__pwned');
  });

  it('other attempts to smuggle code through arguments stay text', () => {
    const attempts = [
      'victim.example##+js(set-constant, a, ${globalThis.__pwned=1})',
      'victim.example##+js(set-constant, a, `+(globalThis.__pwned=1)+`)',
      'victim.example##+js(set-constant, a, \\`+(globalThis.__pwned=1)+\\`)',
      'victim.example##+js(set-constant, a, %60%2B(globalThis.__pwned=1)%2B%60)',
      'victim.example##+js(set-constant, a, \\u0060+(globalThis.__pwned=1)+\\u0060)',
      "victim.example##+js(set-constant, a, '`,(globalThis.__pwned=1),`')",
    ];
    for (const rule of attempts) {
      const { engine } = engineFactory.compile({ lists: [{ id: 'builtin', text: rule, trusted: true }], resources: library });
      for (const script of engine.getInitialCosmetics(PAGE, { styles: false, scriptlets: true }).scripts) {
        expect(hasWellFormedArguments(script), rule).toBe(true);
        const sandbox: { __pwned?: number; decodeURIComponent: typeof decodeURIComponent } = { decodeURIComponent };
        // The argument list as the page would evaluate it, including the engine's decoding step.
        runInNewContext(`[${ARGUMENTS(script)}].map((a) => { try { return decodeURIComponent(a); } catch (e) { return a; } })`, sandbox);
        expect(sandbox.__pwned, rule).toBeUndefined();
      }
    }
  });

  it('ordinary rules, including the complicated ones real lists use, are untouched', () => {
    const rules = [
      'victim.example##+js(set-constant, ads.enabled, false)',
      "victim.example##+js(trusted-replace-xhr-response, '\"adPlacements\"', '\"no_ads\"', /playlist\\?list=|\\/player(?:\\?.+)?$|watch\\?[tv]=/)",
      'victim.example##+js(trusted-replace-xhr-response, /"adPlacements.*?([A-Z]"\\}|"\\}{2\\,4})\\}\\]\\,/, , /\\/player(?:\\?.+)?$/)',
      'victim.example##+js(json-prune-fetch-response, adPlacements adSlots, , propsToMatch, /\\/player(\\?|$)/)',
      'victim.example##+js(nano-stb, [native code], 17000, 0.001)',
      'victim.example##+js(trusted-edit-inbound-object, JSON.stringify, 0, [?.attestationRequest][?.context.client.userAgent*="eafg"]+={"params":"eAFgAQ"})',
      'victim.example##+js(no-xhr-if, /\\/api\\/stats\\/atr\\?.+?&fexp=v1%[-%0-9C]{300\\,}&/ method:POST)',
      'victim.example##+js(set-constant, price, $100)',
      'victim.example##+js(noeval-if, `quoted with backticks`)',
    ];
    const { engine } = engineFactory.compile({ lists: [{ id: 'builtin', text: rules.join('\n'), trusted: true }], resources: library });
    const { scripts } = engine.getInitialCosmetics(PAGE, { styles: false, scriptlets: true });
    expect(scripts).toHaveLength(rules.length);
    for (const script of scripts) expect(hasWellFormedArguments(script)).toBe(true);
  });

  it('judges argument lists strictly', () => {
    const wrap = (args: string) => `(function f(){})(...[${args}].filter((a,i) => a !== '{{'+(i+1)+'}}').map((a) => decodeURIComponent(a)))`;
    expect(hasWellFormedArguments(wrap('`a`,`{{2}}`'))).toBe(true);
    expect(hasWellFormedArguments(wrap('`a\\`b`,`\\$\\{x\\}`'))).toBe(true);
    expect(hasWellFormedArguments(wrap('`a`,alert`1`,`b`'))).toBe(false);
    expect(hasWellFormedArguments(wrap('`a`+alert(1)+`b`'))).toBe(false);
    expect(hasWellFormedArguments(wrap('`${alert(1)}`'))).toBe(false);
    expect(hasWellFormedArguments(wrap('`a`,`b'))).toBe(false);
    expect(hasWellFormedArguments(wrap(''))).toBe(false);
    expect(hasWellFormedArguments('(function f(){})(...[`a`]')).toBe(false);
    // A redirect resource used as scriptlet: plain code without argument list.
    expect(hasWellFormedArguments('(function(){ window.noop = 1; })();')).toBe(true);
  });
});
