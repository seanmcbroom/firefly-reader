// Checks for request fields. Each returns the value with its proper type, or throws HttpError(400) saying what was expected,
// so a handler validates its whole request before it changes anything.
import path from 'node:path';
import { HttpError } from './server.ts';

const bad = (message: string): HttpError => new HttpError(400, message);

/** `v` if it is one of `allowed`. */
export function oneOf<T extends string>(
  name: string,
  allowed: readonly T[],
  v: unknown,
): T {
  const found = allowed.find(a => a === v);
  if (found === undefined)
    throw bad(`${name} must be one of ${allowed.join(', ')}`);
  return found;
}

/** `v` if it is a whole number from `min` to `max`. */
export function intInRange(
  name: string,
  v: unknown,
  min: number,
  max: number,
): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max)
    throw bad(`${name} must be a whole number from ${min} to ${max}`);
  return v;
}

export function bool(name: string, v: unknown): boolean {
  if (typeof v !== 'boolean') throw bad(`${name} must be true or false`);
  return v;
}

/** `v` if it is a string (`nonEmpty`: with something besides spaces). */
export function str(name: string, v: unknown, nonEmpty = false): string {
  if (typeof v !== 'string' || (nonEmpty && !v.trim()))
    throw bad(nonEmpty ? `${name} is required` : `${name} must be text`);
  return v;
}

/** `v` if it is a list of strings. */
export function strList(name: string, v: unknown): string[] {
  if (!Array.isArray(v) || !v.every(s => typeof s === 'string'))
    throw bad(`${name} must be a list of text`);
  return v as string[];
}

/** An id from the query string (a dictionary's zip name): its last path part, so it can't name a file outside its folder. */
export function idParam(url: URL, name = 'id'): string {
  return path.basename(url.searchParams.get(name) ?? '');
}
