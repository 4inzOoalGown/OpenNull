/** Minimal runtime validators used for IPC arguments and imported data. */
export class ValidationError extends Error {}

export type Validator<T> = (value: unknown, path?: string) => T;

const fail = (path: string, expected: string): never => {
  throw new ValidationError(`${path || 'value'}: expected ${expected}`);
};

export const v = {
  string:
    (max = 4096, min = 0): Validator<string> =>
    (x, p = '') =>
      typeof x === 'string' && x.length <= max && x.length >= min ? x : fail(p, `string(${min}..${max})`),
  number:
    (min = -Number.MAX_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): Validator<number> =>
    (x, p = '') =>
      typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max ? x : fail(p, `number(${min}..${max})`),
  int:
    (min = -Number.MAX_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): Validator<number> =>
    (x, p = '') =>
      typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max ? x : fail(p, `int(${min}..${max})`),
  boolean: (): Validator<boolean> => (x, p = '') => (typeof x === 'boolean' ? x : fail(p, 'boolean')),
  literal:
    <const T extends readonly (string | number | boolean | null)[]>(...options: T): Validator<T[number]> =>
    (x, p = '') =>
      options.includes(x as never) ? (x as T[number]) : fail(p, `one of ${options.join('|')}`),
  optional:
    <T>(inner: Validator<T>): Validator<T | undefined> =>
    (x, p = '') =>
      x === undefined || x === null ? undefined : inner(x, p),
  nullable:
    <T>(inner: Validator<T>): Validator<T | null> =>
    (x, p = '') =>
      x === null ? null : inner(x, p),
  array:
    <T>(inner: Validator<T>, maxLength = 10_000): Validator<T[]> =>
    (x, p = '') => {
      if (!Array.isArray(x) || x.length > maxLength) return fail(p, `array(<=${maxLength})`);
      return x.map((item, i) => inner(item, `${p}[${i}]`));
    },
  /** Strict object: unknown keys are rejected. */
  object:
    <S extends Record<string, Validator<unknown>>>(shape: S): Validator<{ [K in keyof S]: ReturnType<S[K]> }> =>
    (x, p = '') => {
      if (typeof x !== 'object' || x === null || Array.isArray(x)) return fail(p, 'object');
      const input = x as Record<string, unknown>;
      for (const key of Object.keys(input)) {
        if (!Object.prototype.hasOwnProperty.call(shape, key)) fail(`${p}.${key}`, 'no unknown keys');
      }
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(shape)) {
        const value = shape[key]!(input[key], `${p}.${key}`);
        if (value !== undefined) out[key] = value;
      }
      return out as { [K in keyof S]: ReturnType<S[K]> };
    },
  tuple:
    <T extends Validator<unknown>[]>(...items: T): Validator<{ [K in keyof T]: T[K] extends Validator<infer U> ? U : never }> =>
    (x, p = '') => {
      if (!Array.isArray(x) || x.length > items.length) return fail(p, `tuple(${items.length})`);
      return items.map((item, i) => item(x[i], `${p}[${i}]`)) as never;
    },
  any: (): Validator<unknown> => (x) => x,
};
