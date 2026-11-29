import assert from "node:assert/strict";
import test from "node:test";
import { matchSegments, rankPaths } from "./search.mjs";

const pathsFor = (paths, query) => rankPaths([], paths, query).map(({ path }) => path);

test("ranks exact basename, basename substring, path substring, basename fuzzy, and path fuzzy", () => {
  const ranked = ["deep/ab", "o/AB.js", "ab-folder/a-b.js", "p/a-b.js", "a/out/b.js"];
  assert.deepEqual(pathsFor([...ranked].reverse(), "AB"), ranked);
});

test("ranks fuzzy paths by consecutive pairs, boundaries, gaps, and starts in that order", () => {
  assert.deepEqual(pathsFor(["a_b_c", "abxxxxxxxx_c"], "abc"), ["abxxxxxxxx_c", "a_b_c"]);
  assert.deepEqual(pathsFor(["axbxcy", "a___B___C"], "abc"), ["a___B___C", "axbxcy"]);
  assert.deepEqual(pathsFor(["a___B___C", "a_B_C-long"], "abc"), ["a_B_C-long", "a___B___C"]);
  assert.deepEqual(pathsFor(["xxab_c", "root/xab_c-long"], "abc"), ["root/xab_c-long", "xxab_c"]);
});

test("greedily matches in order and groups consecutive highlights", () => {
  assert.deepEqual(rankPaths([], ["a_xxa-bc", "bc-a"], "abc"), [
    { path: "a_xxa-bc", ranges: [[0, 1], [6, 8]] },
  ]);
});

test("recognizes separators and lowercase-to-uppercase boundaries", () => {
  for (const separator of ["\\", ".", "_", "-", " "]) {
    const boundary = `az${separator}Bz${separator}C`;
    assert.deepEqual(pathsFor(["azBzc", boundary], "abc"), [boundary, "azBzc"]);
  }
  assert.deepEqual(pathsFor(["azbzC", "azBzC-long"], "abc"), ["azBzC-long", "azbzC"]);
  assert.deepEqual(pathsFor(["x/azbz/fc", "az/Bz/C"], "abc"), ["az/Bz/C", "x/azbz/fc"]);
});

test("ties sort by path length then code-unit order and duplicate paths count once", () => {
  const candidates = ["long/a-b", "z/a-b", "A/a-b", "ä/a-b", "z/a-b"];
  assert.deepEqual(rankPaths(["z/a-b", "A/a-b"], candidates, "ab").map(({ path }) => path), [
    "A/a-b", "z/a-b", "ä/a-b", "long/a-b",
  ]);
});

test("spaces and punctuation are literal, and empty or unmatched queries have no results", () => {
  const paths = ["a b", "ab", "a-b", "a+b", "[a].txt", " z "];
  assert.deepEqual(pathsFor(paths, "a b"), ["a b"]);
  assert.deepEqual(pathsFor(paths, " z "), [" z "]);
  assert.deepEqual(pathsFor(paths, "a-b"), ["a-b"]);
  assert.deepEqual(pathsFor(paths, "[]."), ["[a].txt"]);
  assert.deepEqual(pathsFor(paths, ""), []);
  assert.deepEqual(pathsFor(paths, "zzz"), []);
});

test("preserves original Unicode offsets across folding expansion and astral characters", () => {
  const path = "İ/😀ẞÖ.log";
  assert.deepEqual(rankPaths([], [path], "😀ßö"), [{ path, ranges: [[2, 6]] }]);
  assert.deepEqual(rankPaths([], [path], "i😀ö"), [{ path, ranges: [[0, 1], [2, 4], [5, 6]] }]);
  assert.deepEqual(pathsFor(["ΟΣ.txt"], "οσ"), ["ΟΣ.txt"]);
});

test("splits one highlighted path run across folder and basename without changing its text", () => {
  const path = "src/Button.js";
  const [{ ranges }] = rankPaths([], [path], "c/Bu");
  assert.deepEqual(matchSegments(path, ranges, 0, 4), [
    { text: "sr", matched: false }, { text: "c/", matched: true },
  ]);
  assert.deepEqual(matchSegments(path, ranges, 4, path.length), [
    { text: "Bu", matched: true }, { text: "tton.js", matched: false },
  ]);
});

test("finds a late exact match among 200,000 paths before limiting results", t => {
  const paths = Array.from({ length: 199999 }, (_, i) => `src/${i}/ab-component.js`);
  paths.push("last/AB");
  const start = performance.now();
  const results = rankPaths([], paths, "ab", 500);
  t.diagnostic(`200,000 paths: ${(performance.now() - start).toFixed(1)} ms`);
  assert.equal(results.length, 500);
  assert.equal(results[0].path, "last/AB");
});
