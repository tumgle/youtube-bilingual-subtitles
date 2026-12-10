/**
 * English lemmatizer: handles irregular verbs/nouns/adjectives and morphological inflections.
 * Used together with ECDICT's exchange lemma table for offline dictionary lookups.
 */
export const IRREGULAR_LEMMAS: Readonly<Record<string, string>> = {
  // Verbs
  am: 'be',
  is: 'be',
  are: 'be',
  was: 'be',
  were: 'be',
  been: 'be',
  being: 'be',
  has: 'have',
  had: 'have',
  having: 'have',
  does: 'do',
  did: 'do',
  done: 'do',
  went: 'go',
  gone: 'go',
  goes: 'go',
  said: 'say',
  made: 'make',
  took: 'take',
  taken: 'take',
  came: 'come',
  saw: 'see',
  seen: 'see',
  knew: 'know',
  known: 'know',
  got: 'get',
  gotten: 'get',
  gave: 'give',
  given: 'give',
  found: 'find',
  thought: 'think',
  told: 'tell',
  became: 'become',
  shown: 'show',
  left: 'leave',
  felt: 'feel',
  brought: 'bring',
  began: 'begin',
  begun: 'begin',
  kept: 'keep',
  held: 'hold',
  wrote: 'write',
  written: 'write',
  stood: 'stand',
  heard: 'hear',
  meant: 'mean',
  met: 'meet',
  ran: 'run',
  paid: 'pay',
  sat: 'sit',
  spoke: 'speak',
  spoken: 'speak',
  lay: 'lie',
  lain: 'lie',
  led: 'lead',
  grew: 'grow',
  grown: 'grow',
  lost: 'lose',
  fell: 'fall',
  fallen: 'fall',
  sent: 'send',
  built: 'build',
  understood: 'understand',
  drew: 'draw',
  drawn: 'draw',
  broke: 'break',
  broken: 'break',
  spent: 'spend',
  rose: 'rise',
  risen: 'rise',
  drove: 'drive',
  driven: 'drive',
  bought: 'buy',
  wore: 'wear',
  worn: 'wear',
  chose: 'choose',
  chosen: 'choose',
  ate: 'eat',
  eaten: 'eat',
  drank: 'drink',
  drunk: 'drink',
  sang: 'sing',
  sung: 'sing',
  swam: 'swim',
  swum: 'swim',
  flew: 'fly',
  flown: 'fly',
  threw: 'throw',
  thrown: 'throw',
  caught: 'catch',
  taught: 'teach',
  fought: 'fight',
  sought: 'seek',
  forgot: 'forget',
  forgotten: 'forget',
  forgave: 'forgive',
  forgiven: 'forgive',
  hid: 'hide',
  hidden: 'hide',
  bit: 'bite',
  bitten: 'bite',
  shook: 'shake',
  shaken: 'shake',
  stole: 'steal',
  stolen: 'steal',
  tore: 'tear',
  torn: 'tear',
  froze: 'freeze',
  frozen: 'freeze',
  swore: 'swear',
  sworn: 'swear',
  blew: 'blow',
  blown: 'blow',
  woke: 'wake',
  woken: 'wake',
  rode: 'ride',
  ridden: 'ride',
  rang: 'ring',
  rung: 'ring',
  sank: 'sink',
  sunk: 'sink',
  hung: 'hang',
  dug: 'dig',
  stuck: 'stick',
  struck: 'strike',
  swung: 'swing',
  won: 'win',
  slept: 'sleep',
  swept: 'sweep',
  wept: 'weep',
  crept: 'creep',
  dealt: 'deal',
  lent: 'lend',
  bent: 'bend',
  lit: 'light',
  slid: 'slide',
  fed: 'feed',
  fled: 'flee',
  bled: 'bleed',
  bred: 'breed',
  shot: 'shoot',
  sold: 'sell',
  shone: 'shine',
  forbade: 'forbid',
  forbidden: 'forbid',
  arose: 'arise',
  arisen: 'arise',
  borne: 'bear',
  bore: 'bear',
  beaten: 'beat',
  strucken: 'strike',
  swollen: 'swell',
  woven: 'weave',
  wove: 'weave',
  // Adjectives / Adverbs
  better: 'good',
  best: 'good',
  worse: 'bad',
  worst: 'bad',
  further: 'far',
  furthest: 'far',
  farther: 'far',
  farthest: 'far',
  less: 'little',
  least: 'little',
  more: 'much',
  most: 'much',
  // Irregular plurals
  children: 'child',
  men: 'man',
  women: 'woman',
  people: 'person',
  mice: 'mouse',
  teeth: 'tooth',
  feet: 'foot',
  geese: 'goose',
  oxen: 'ox',
  lives: 'life',
  knives: 'knife',
  wives: 'wife',
  leaves: 'leaf',
  wolves: 'wolf',
  shelves: 'shelf',
  halves: 'half',
  thieves: 'thief',
  calves: 'calf',
  loaves: 'loaf',
  analyses: 'analysis',
  crises: 'crisis',
  theses: 'thesis',
  hypotheses: 'hypothesis',
  phenomena: 'phenomenon',
  criteria: 'criterion',
  indices: 'index',
  appendices: 'appendix',
  matrices: 'matrix',
  vertices: 'vertex',
  fungi: 'fungus',
  nuclei: 'nucleus',
  radii: 'radius',
  stimuli: 'stimulus',
  alumni: 'alumnus',
  bacteria: 'bacterium',
};

/**
 * Generate ordered base-form candidates for an English word or phrase.
 */
export function generateLemmaCandidates(rawInput: string): string[] {
  const normalized = rawInput
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
    .replace(/\s+/g, ' ');

  if (!normalized) return [];

  const candidates: string[] = [];
  const add = (w: string) => {
    if (w && !candidates.includes(w)) {
      candidates.push(w);
    }
  };

  add(normalized);

  // If multi-word phrase (e.g. "gave up", "taking care of"), also try lemmatizing the first word
  if (normalized.includes(' ')) {
    const parts = normalized.split(' ');
    const firstCandidates = generateSingleWordCandidates(parts[0]);
    for (const fc of firstCandidates) {
      add([fc, ...parts.slice(1)].join(' '));
    }
    return candidates;
  }

  for (const c of generateSingleWordCandidates(normalized)) {
    add(c);
  }
  return candidates;
}

function generateSingleWordCandidates(word: string): string[] {
  const out: string[] = [];
  const add = (w: string) => {
    if (w && w.length >= 1 && !out.includes(w)) {
      out.push(w);
    }
  };

  add(word);

  // Strip possessive 's
  if (word.endsWith("'s") && word.length > 2) {
    const stem = word.slice(0, -2);
    add(stem);
    word = stem;
  }

  // Irregular dictionary
  if (IRREGULAR_LEMMAS[word]) {
    add(IRREGULAR_LEMMAS[word]);
  }

  // -ies -> -y (studies -> study, stories -> story)
  if (word.endsWith('ies') && word.length > 3) {
    add(word.slice(0, -3) + 'y');
  }

  // -ied -> -y (studied -> study, tried -> try)
  if (word.endsWith('ied') && word.length > 3) {
    add(word.slice(0, -3) + 'y');
  }

  // -ves -> -f / -fe (knives -> knife, leaves -> leaf)
  if (word.endsWith('ves') && word.length > 3) {
    add(word.slice(0, -3) + 'fe');
    add(word.slice(0, -3) + 'f');
  }

  // -es -> '' (watches -> watch, boxes -> box, goes -> go)
  if (word.endsWith('es') && word.length > 3) {
    add(word.slice(0, -2));
    add(word.slice(0, -1));
  }

  // -s -> '' (runs -> run, books -> book)
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 2) {
    add(word.slice(0, -1));
  }

  // -ing (running -> run, making -> make, dying -> die, playing -> play)
  if (word.endsWith('ing') && word.length > 4) {
    const stem = word.slice(0, -3);
    if (stem.endsWith('y') && stem.length >= 2) {
      add(stem.slice(0, -1) + 'ie'); // dying -> die, lying -> lie
    }
    // Doubled final consonant: running -> run, stopping -> stop
    if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1));
    }
    add(stem); // playing -> play
    add(stem + 'e'); // making -> make
  }

  // -ed (stopped -> stop, loved -> love, worked -> work)
  if (word.endsWith('ed') && word.length > 3) {
    const stem = word.slice(0, -2);
    if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1)); // stopped -> stop
    }
    add(word.slice(0, -1)); // loved -> love, decided -> decide
    add(stem); // worked -> work
  }

  // -ier / -iest -> -y (happier -> happy)
  if (word.endsWith('ier') && word.length > 4) {
    add(word.slice(0, -3) + 'y');
  }
  if (word.endsWith('iest') && word.length > 5) {
    add(word.slice(0, -4) + 'y');
  }

  // -er / -est (bigger -> big, larger -> large, faster -> fast)
  if (word.endsWith('er') && word.length > 3) {
    const stem = word.slice(0, -2);
    if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1));
    }
    add(stem);
    add(stem + 'e');
  }
  if (word.endsWith('est') && word.length > 4) {
    const stem = word.slice(0, -3);
    if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1));
    }
    add(stem);
    add(stem + 'e');
  }

  // -ly (quickly -> quick, happily -> happy)
  if (word.endsWith('ily') && word.length > 4) {
    add(word.slice(0, -3) + 'y');
  } else if (word.endsWith('ly') && word.length > 4) {
    add(word.slice(0, -2));
    add(word.slice(0, -2) + 'e');
  }

  return out;
}
