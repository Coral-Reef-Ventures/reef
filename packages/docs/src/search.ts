/**
 * Search over a set of passages held in memory, ranked for a question with BM25 and a light stemmer: a docs site's
 * sections, written to one static file at build and ranked in the reader's browser. A few hundred passages rank in
 * well under a millisecond, with no server, no index service and nothing typed leaving the page. It imports nothing,
 * so a browser, a function and a script run the same ranking.
 */

/** One passage: one section of one document, with the id it is opened by. */
export type Passage = { id: string; document: string; title: string; heading?: string; text: string };

/** Words too common to narrow a search. */
export const stopWords: ReadonlySet<string> = new Set(
  "a an and are as at be but by for from has have in into is it its of on or that the this to was were will with".split(
    " ",
  ),
);

/** Longer words are cut here, so a pasted token cannot make an oversized term. */
export const maxTermLength = 40;

const isWordChar = (char: string): boolean => (char >= "0" && char <= "9") || char.toLowerCase() !== char.toUpperCase();

/** The words of a text, letters and digits, lowercased, in order, repeats kept. */
export const tokenize = (text: string): string[] => {
  const words: string[] = [];
  let current = "";
  const flush = () => {
    if (current !== "") {
      words.push(current.slice(0, maxTermLength));
      current = "";
    }
  };
  for (const char of text.toLowerCase()) {
    if (isWordChar(char)) {
      current += char;
    } else {
      flush();
    }
  }
  flush();
  return words;
};

/** Words a question carries that say nothing about which passage answers it. */
const questionWords: ReadonlySet<string> = new Set(
  "about after again all also am any can could did do does doing don each find get gets got how i if just locate me might more most much my need not now off one only other our out over same should so some still such than them then there these they those through too us very want way we what when where which while who whom why would you your".split(
    " ",
  ),
);

/**
 * A word cut to a stem, so "blocked", "blocks" and "blocking" match one another: a light suffix-stripper, not Porter.
 * A word of four letters or fewer is kept whole.
 */
export const stem = (word: string): string => {
  if (word.length <= 4) {
    return word;
  }
  for (const [suffix, replacement] of [
    ["ies", "y"],
    ["ing", ""],
    ["ers", "er"],
    ["ed", ""],
    ["ches", "ch"],
    ["shes", "sh"],
    ["xes", "x"],
    ["s", ""],
  ] as const) {
    if (word.endsWith(suffix) && !word.endsWith("ss") && word.length - suffix.length >= 3) {
      return `${word.slice(0, -suffix.length)}${replacement}`;
    }
  }
  return word;
};

const noWords: ReadonlySet<string> = new Set();

/**
 * The stems a text is searched by, in order, repeats kept; a single letter (the t of can't) is no word. `ignored` are
 * words that say nothing on this site, such as the product's own name, in lower case.
 */
export const searchTerms = (text: string, ignored: ReadonlySet<string> = noWords): string[] =>
  tokenize(text)
    .filter((word) => word.length > 1 && !(stopWords.has(word) || questionWords.has(word) || ignored.has(word)))
    .map(stem);

/** How much a word in the title or the heading counts against one in the text. */
const titleWeight = 3;
const headingWeight = 2;
// BM25's usual constants.
const k1 = 1.2;
const b = 0.75;

type Indexed = { passage: Passage; terms: Map<string, number>; length: number };

/** Passages ready to search: each one's term counts, how many carry each term, and the words left out of both. */
export type PassageIndex = {
  passages: Indexed[];
  documentFrequency: Map<string, number>;
  averageLength: number;
  ignored: ReadonlySet<string>;
};

export const indexPassages = (
  passages: readonly Passage[],
  { ignored = noWords }: { ignored?: ReadonlySet<string> } = {},
): PassageIndex => {
  const indexed = passages.map((passage) => {
    const terms = new Map<string, number>();
    const add = (text: string | undefined, weight: number) => {
      for (const term of searchTerms(text ?? "", ignored)) {
        terms.set(term, (terms.get(term) ?? 0) + weight);
      }
    };
    add(passage.title, titleWeight);
    add(passage.heading, headingWeight);
    add(passage.text, 1);
    const length = [...terms.values()].reduce((sum, count) => sum + count, 0);
    return { passage, terms, length };
  });
  const documentFrequency = new Map<string, number>();
  for (const { terms } of indexed) {
    for (const term of terms.keys()) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }
  const averageLength = indexed.reduce((sum, { length }) => sum + length, 0) / Math.max(indexed.length, 1);
  return { passages: indexed, documentFrequency, averageLength, ignored };
};

export type SearchOptions = {
  /** The most passages to return. */
  limit: number;
  /**
   * Documents to rank higher: the ones about the page the question was asked on. Their passages' scores are multiplied
   * by `boostFactor`, so the page decides between passages the words already match, never on its own.
   */
  boost?: ReadonlySet<string>;
  /** Documents to leave out: those the reader should not be sent to. */
  exclude?: ReadonlySet<string>;
};

export const boostFactor = 1.5;

/** The shortest stem a word may share as its start with another and still match it ("attach", "attachment"). */
export const prefixLength = 5;
/** How much a match by a shared start counts against the word itself. */
export const prefixWeight = 0.7;

/** How well a question's stem matches a passage's: 1 for the same, `prefixWeight` where one starts the other. */
export const matchWeight = (asked: string, word: string): number => {
  if (asked === word) {
    return 1;
  }
  const [shorter, longer] = asked.length <= word.length ? [asked, word] : [word, asked];
  return shorter.length >= prefixLength && longer.startsWith(shorter) ? prefixWeight : 0;
};

export type RankedPassage = { passage: Passage; score: number };

/** How rare a stem is across the passages, as BM25 weighs it. */
const inverseFrequency = (index: PassageIndex) => (term: string) => {
  const carrying = index.documentFrequency.get(term) ?? 0;
  return Math.log(1 + (index.passages.length - carrying + 0.5) / (carrying + 0.5));
};

/** One passage's BM25 score for the asked stems, each counted by its best match in the passage (`matchWeight`). */
const scoreOf = (
  { terms, length }: Indexed,
  asked: readonly string[],
  idf: (term: string) => number,
  averageLength: number,
): number => {
  const norm = k1 * (1 - b + (b * length) / averageLength);
  let score = 0;
  for (const term of asked) {
    let best = 0;
    for (const [word, frequency] of terms) {
      const weight = matchWeight(term, word);
      if (weight > 0) {
        best = Math.max(best, (weight * idf(word) * frequency * (k1 + 1)) / (frequency + norm));
      }
    }
    score += best;
  }
  return score;
};

/**
 * The passages that share a stem with the question, best first: BM25 over the title, heading and text, each stem
 * matched by the same stem or, a little less, by a word it starts or that starts it (`matchWeight`), ties broken by the
 * passage's id. A question with no word left after the stop words matches nothing.
 */
export const searchPassages = (
  index: PassageIndex,
  question: string,
  { limit, boost, exclude }: SearchOptions,
): RankedPassage[] => {
  const asked = [...new Set(searchTerms(question, index.ignored))];
  if (asked.length === 0) {
    return [];
  }
  const idf = inverseFrequency(index);
  const ranked: RankedPassage[] = [];
  for (const indexed of index.passages) {
    if (exclude?.has(indexed.passage.document)) {
      continue;
    }
    const score = scoreOf(indexed, asked, idf, index.averageLength);
    if (score > 0) {
      ranked.push({
        passage: indexed.passage,
        score: boost?.has(indexed.passage.document) ? score * boostFactor : score,
      });
    }
  }
  return ranked
    .sort((left, right) => right.score - left.score || left.passage.id.localeCompare(right.passage.id))
    .slice(0, limit);
};

/**
 * A ranking with each document once, at its best passage, best first, at most `limit`: what a search box lists, so
 * eight results are eight pages.
 */
export const bestPerDocument = (ranked: readonly RankedPassage[], limit: number): RankedPassage[] => {
  const seen = new Set<string>();
  const kept: RankedPassage[] = [];
  for (const result of ranked) {
    if (!seen.has(result.passage.document) && kept.length < limit) {
      seen.add(result.passage.document);
      kept.push(result);
    }
  }
  return kept;
};

/** How much of a passage a search result quotes. */
export const quoteLength = 140;

const cutAt = (text: string, length: number) =>
  text.length <= length ? text : `${text.slice(0, Math.max(text.lastIndexOf(" ", length), 1))}…`;

/**
 * About `length` characters of a passage for a search result: from the start when the first word sharing a query
 * stem's start falls early enough to show, else from the sentence holding it, or from just before it in a long one.
 */
export const quotePassage = (text: string, query: string, length = quoteLength): string => {
  const lower = text.toLowerCase();
  const hits = searchTerms(query)
    .map((term) => term.slice(0, prefixLength).replace(/[^a-z0-9]/g, ""))
    .filter((start) => start !== "")
    .map((start) => lower.search(new RegExp(`\\b${start}`)))
    .filter((at) => at >= 0);
  const first = hits.length > 0 ? Math.min(...hits) : 0;
  if (first <= length * 0.6) {
    return cutAt(text, length);
  }
  const sentence = text.lastIndexOf(". ", first) + 2;
  const start = sentence >= 2 && first - sentence <= length * 0.5 ? sentence : text.lastIndexOf(" ", first - 20) + 1;
  return `…${cutAt(text.slice(start), length)}`;
};
