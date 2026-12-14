import { describe, expect, it } from 'vitest';
import { taglineOf } from '../src/commentary/tagline';
import { validateNotes } from '../src/commentary/notes';

const file = (tagline?: unknown) => ({ version: 1, replay: 'ab'.repeat(32), author: 'hand', summary: '', notes: [], ...(tagline === undefined ? {} : { tagline }) });

describe('a match tagline', () => {
  it('is optional in a notes file, cleaned, and held to 8 words and 48 characters', () => {
    expect(validateNotes(file())).toMatchObject({ ok: true, file: { summary: '' } });
    expect(validateNotes(file()).ok && 'tagline' in (validateNotes(file()) as { file: object }).file).toBe(false);
    expect(validateNotes(file('  Lone  raider topples an idle base ')).ok && (validateNotes(file('  Lone  raider topples an idle base ')) as { file: { tagline: string } }).file.tagline).toBe('Lone raider topples an idle base');
    expect(validateNotes(file('a b c d e f g h i'))).toEqual({ ok: false, errors: ['tagline has 9 words; at most 8 are allowed'] });
    expect(validateNotes(file(7))).toMatchObject({ ok: false });
  });
  it('is read from the text of a notes file, or null', () => {
    expect(taglineOf(JSON.stringify(file(' Stalemate at the  river ')))).toBe('Stalemate at the river');
    expect(taglineOf(JSON.stringify(file()))).toBeNull();
    expect(taglineOf(JSON.stringify(file('x'.repeat(49))))).toBeNull();
    expect(taglineOf('not json')).toBeNull();
    expect(taglineOf('[]')).toBeNull();
  });
});
