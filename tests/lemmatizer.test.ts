import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateLemmaCandidates } from '../src/shared/lemmatizer';

describe('lemmatizer & offline ECDICT subset', () => {
  it('reduces inflected English forms to base lemmas', () => {
    expect(generateLemmaCandidates('went')).toContain('go');
    expect(generateLemmaCandidates('studies')).toContain('study');
    expect(generateLemmaCandidates('running')).toContain('run');
    expect(generateLemmaCandidates('stopped')).toContain('stop');
    expect(generateLemmaCandidates('making')).toContain('make');
    expect(generateLemmaCandidates('children')).toContain('child');
    expect(generateLemmaCandidates('gave up')).toContain('give up');
    expect(generateLemmaCandidates('taking care of')).toContain('take care of');
  });

  it('verifies ECDICT subset JSON contains common words, phrases, and lemmas', () => {
    const dictPath = path.resolve(process.cwd(), 'public/assets/ecdict-common.json');
    const raw = JSON.parse(fs.readFileSync(dictPath, 'utf8')) as {
      entries: Record<string, [string, string]>;
      lemmas: Record<string, string>;
    };

    expect(Object.keys(raw.entries).length).toBeGreaterThan(20000);
    expect(raw.entries['go']).toBeDefined();
    expect(raw.entries['study']).toBeDefined();
    expect(raw.entries['run']).toBeDefined();
    expect(raw.entries['bank']).toBeDefined();
    expect(raw.entries['give up']).toBeDefined();
    expect(raw.entries['take care of']).toBeDefined();

    // Check lemma lookup for went & studies
    const wentTarget = raw.lemmas['went'] || generateLemmaCandidates('went').find((c) => raw.entries[c]);
    const studiesTarget =
      raw.lemmas['studies'] || generateLemmaCandidates('studies').find((c) => raw.entries[c]);
    expect(wentTarget).toBe('go');
    expect(studiesTarget).toBe('study');
  });
});
