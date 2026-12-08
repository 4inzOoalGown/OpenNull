import { describe, expect, it } from 'vitest';
import { engineFactory, preprocessorConditionHolds } from '@browser/adblock-engine';

const PAGE = 'https://www.youtube.com/watch?v=abc';

/** Rules restricted to HTTP methods ($method=…), which the underlying engine rejects on its own. */
describe('method-restricted network rules', () => {
  // The first rule is the one uBlock Origin's quick fixes use against advertising video data on YouTube.
  const RULES = [
    '/\\.googlevideo\\.com\\/videoplayback\\?expire=(?:[02-9]\\d+|1[1-68-9]\\d+|17[1-7]\\d+)&/$xhr,3p,method=get,domain=www.youtube.com',
    '||upload.example^$method=post|put',
    '||notget.example^$method=~get',
    '||general.example^$xhr',
    '@@||general.example^$xhr,method=head',
    '||cancelled.example^$xhr,method=post',
    '||cancelled.example^$xhr,method=post,badfilter',
    '||plain.example^',
    // Not understood even without the method option: must stay unsupported, not become a broader rule.
    '||header.example^$xhr,method=get,header=x-test',
    '!#if env_firefox',
    '||firefox-only.example^$method=get',
    '!#endif',
    '!#if env_chromium && !env_mobile',
    '||chromium-only.example^$method=get',
    '!#endif',
  ].join('\n');
  const { engine, perList } = engineFactory.compile({ lists: [{ id: 'a', text: RULES }] });
  const action = (url: string, method: string | undefined, type = 'xhr', e = engine) => e.match({ url, type, sourceUrl: PAGE, method }).action;

  it('counts them as supported', () => {
    expect(perList.a!.networkFilters).toBe(9);
    // Left as unsupported: the rule with a header option and the one inside the Firefox-only block.
    expect(perList.a!.unsupported).toBe(2);
  });

  it('applies a rule only to the methods it names', () => {
    const adSegment = 'https://rr3---sn-4g5e6nzz.googlevideo.com/videoplayback?expire=2011111111&ei=x';
    const current = 'https://rr3---sn-4g5e6nzz.googlevideo.com/videoplayback?expire=1796700000&ei=x';
    expect(action(adSegment, 'GET')).toBe('block');
    expect(action(adSegment, 'POST')).toBe('allow');
    expect(action(current, 'GET')).toBe('allow');
    expect(action(adSegment, 'GET', 'media')).toBe('allow');
    expect(action('https://upload.example/x', 'POST')).toBe('block');
    expect(action('https://upload.example/x', 'put')).toBe('block');
    expect(action('https://upload.example/x', 'GET')).toBe('allow');
    expect(action('https://notget.example/x', 'GET')).toBe('allow');
    expect(action('https://notget.example/x', 'DELETE')).toBe('block');
  });

  it('does nothing when the caller does not know the method', () => {
    expect(action('https://upload.example/x', undefined)).toBe('allow');
    expect(action('https://plain.example/x', undefined)).toBe('block');
  });

  it('lets a method exception lift a general rule, and badfilter cancel a method rule', () => {
    expect(action('https://general.example/x', 'GET')).toBe('block');
    expect(action('https://general.example/x', 'HEAD')).toBe('allow');
    expect(engine.match({ url: 'https://general.example/x', type: 'xhr', sourceUrl: PAGE, method: 'HEAD' }).exception).toBe(true);
    expect(action('https://cancelled.example/x', 'POST')).toBe('allow');
  });

  it('never turns a rule with other unsupported options into a broader one', () => {
    expect(action('https://header.example/x', 'GET')).toBe('allow');
  });

  it('honours the conditional blocks of the lists', () => {
    expect(action('https://firefox-only.example/x', 'GET')).toBe('allow');
    expect(action('https://chromium-only.example/x', 'GET')).toBe('block');
  });

  it('survives serialization and rejects damaged data', () => {
    const bytes = engine.serialize();
    const restored = engineFactory.deserialize(bytes);
    expect(action('https://upload.example/x', 'POST', 'xhr', restored)).toBe('block');
    expect(action('https://upload.example/x', 'GET', 'xhr', restored)).toBe('allow');
    expect(action('https://plain.example/x', 'GET', 'xhr', restored)).toBe('block');
    expect(() => engineFactory.deserialize(bytes.subarray(0, bytes.byteLength - 10))).toThrow();
    expect(() => engineFactory.deserialize(new Uint8Array(40))).toThrow();
    const noMethod = engineFactory.compile({ lists: [{ id: 'b', text: '||plain.example^' }] }).engine;
    expect(action('https://plain.example/x', 'GET', 'xhr', engineFactory.deserialize(noMethod.serialize()))).toBe('block');
  });

  it('evaluates list conditions', () => {
    const env = new Map([['a', true], ['b', false]]);
    const cases: [string, boolean][] = [['a', true], ['b', false], ['!b', true], ['a && b', false], ['a || b', true], ['!(a && b)', true], ['unknown', false], ['!unknown && a', true], ['(a || b) && !b', true], ['', false]];
    for (const [expression, expected] of cases) expect(preprocessorConditionHolds(expression, env), expression).toBe(expected);
  });
});

describe('general exceptions and method rules', () => {
  it('lets an exception without a method lift a method-restricted rule', () => {
    const { engine } = engineFactory.compile({ lists: [{ id: 'a', text: '||video.example/data$xhr,method=get\n@@||video.example/data$xhr,domain=allowed.example' }] });
    const decide = (sourceUrl: string) => engine.match({ url: 'https://video.example/data?x=1', type: 'xhr', sourceUrl, method: 'GET' });
    expect(decide('https://other.example/').action).toBe('block');
    expect(decide('https://allowed.example/').action).toBe('allow');
    expect(decide('https://allowed.example/').exception).toBe(true);
  });
});
