# Vendored code

## React Bits Carousel

- Upstream: https://github.com/DavidHDev/react-bits
- Path: `src/ts-default/Components/Carousel`
- Commit: `c58b18c20c0ef0e22a22b01fec3ae2ff59f5d5e3`
- Licence: MIT + Commons Clause
- Files: `react-bits/Carousel.tsx`, `react-bits/Carousel.css`

Local edits (everything else is upstream):

1. `Carousel.tsx`: the `@hugeicons/react` and `@hugeicons/core-free-icons` imports and all
   `HugeiconsIcon` usages are replaced by a small inline SVG `Icon` defined in the file. Those
   packages are not dependencies.
2. `Carousel.tsx`: autoplay is disabled when `prefers-reduced-motion: reduce` is set.
3. `Carousel.css`: a `prefers-reduced-motion` block at the end turns off transitions and animations.
4. `Carousel.tsx`: `onKeyDown` looks the key handler up once (type-check under
   `noUncheckedIndexedAccess`).
5. A source header comment at the top of both files.

The files are excluded from Biome (`biome.json`), so upstream formatting is kept as vendored apart from one
`biome check --write` pass that ran before the exclusion was added (whitespace only).
