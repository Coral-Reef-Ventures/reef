"use client";

import { useId, useState } from "react";

import {
  bestPerDocument,
  indexPassages,
  type Passage,
  type PassageIndex,
  quotePassage,
  searchPassages,
} from "../search";
import { searchIndexPath } from "../search-index-path";
import classes from "./DocsSearch.module.css";

/** The most results the box lists, and how many passages are ranked to find that many pages. */
const resultLimit = 8;
const rankedLimit = 60;

type Load = { state: "idle" } | { state: "loading" } | { state: "ready"; index: PassageIndex } | { state: "failed" };

// One index for every box on the page (the tree's and the narrow screen's), fetched the first time either is used.
let shared: Promise<PassageIndex> | undefined;
const loadIndex = (name: string) => {
  shared ??= fetch(searchIndexPath)
    .then((response) => {
      if (!response.ok) {
        throw new Error(`${response.status}`);
      }
      return response.json() as Promise<Passage[]>;
    })
    .then((passages) => indexPassages(passages, { ignored: new Set([name.toLowerCase()]) }))
    .catch((error: unknown) => {
      shared = undefined;
      throw error;
    });
  return shared;
};

/**
 * The docs' search box: the index loads the first time the box is focused, so a page that is only read
 * fetches nothing, and every keystroke ranks the passages in the browser. Nothing typed
 * leaves the page. Each result is a plain link to the page and section it matched.
 */
export const DocsSearch = ({ name }: { name: string }) => {
  const id = useId();
  const [query, setQuery] = useState("");
  const [load, setLoad] = useState<Load>({ state: "idle" });

  const start = () => {
    if (load.state === "idle" || load.state === "failed") {
      setLoad({ state: "loading" });
      loadIndex(name).then(
        (index) => setLoad({ state: "ready", index }),
        () => setLoad({ state: "failed" }),
      );
    }
  };

  const asked = query.trim();
  const results =
    load.state === "ready" && asked
      ? bestPerDocument(searchPassages(load.index, asked, { limit: rankedLimit }), resultLimit)
      : [];

  return (
    <search className={classes.search} data-testid="docs-search">
      <label htmlFor={`${id}-q`} className={classes.label}>
        Search the docs
      </label>
      <input
        id={`${id}-q`}
        type="search"
        className={classes.input}
        placeholder="Search the docs"
        autoComplete="off"
        value={query}
        onFocus={start}
        onChange={(event) => {
          start();
          setQuery(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setQuery("");
          }
        }}
        aria-controls={`${id}-results`}
      />
      {asked !== "" && (
        <div id={`${id}-results`} className={classes.results} aria-live="polite">
          {load.state === "failed" ? (
            <p className={classes.note}>The search could not load. Try again in a moment.</p>
          ) : load.state !== "ready" ? (
            <p className={classes.note}>Searching…</p>
          ) : results.length === 0 ? (
            <p className={classes.note} data-testid="docs-search-none">
              Nothing in the docs matches “{asked}”.
            </p>
          ) : (
            <ul className={classes.list} data-testid="docs-search-results">
              {results.map(({ passage }) => (
                <li key={passage.id}>
                  <a href={passage.id} className={classes.result}>
                    <span className={classes.resultTitle}>
                      {passage.title}
                      {passage.heading && <span className={classes.resultHeading}> › {passage.heading}</span>}
                    </span>
                    {passage.text && <span className={classes.resultText}>{quotePassage(passage.text, asked)}</span>}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </search>
  );
};
