# Contributing to Lumen

Thank you for helping. A few rules keep the project healthy.

## Before you write code

Open an issue first for anything larger than a small fix, so the approach is agreed before you spend time on it.

## The promise that cannot break

Nothing a user indexes may leave their device. A change must not add a network request, a third-party script, analytics or a new host to the Content Security Policy (`vite.config.ts`) without that being the stated point of the change.

## Working on it

```sh
npm install
npm run dev
npm test
npm run build
```

- Keep changes small and in the style of the code around them.
- Text taken from files (names, metadata, text read from photos, saved indexes) goes into the page with `textContent` or through `esc()`, never as raw HTML.
- New logic comes with a test in `src/logic.test.ts`.

## Changes to search

Search quality is measured, not judged by eye. `scripts/eval-search.mjs` scores the real `src/search.ts` against labelled searches. A change is kept only if the searches it was not tuned on, and every control set, improve or hold. Say in the pull request what you measured, and what it costs in speed and download size.

## Licence of your contribution

Lumen is licensed under the [Apache License 2.0](LICENSE). By submitting a contribution you confirm that you wrote it, or otherwise have the right to submit it, and that it is licensed under the Apache License 2.0 like the rest of Lumen.
