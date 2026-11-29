// JavaScript lowercasing can expand a character (İ → i + combining dot).
// Keep the original spans for those paths so highlights never split a character.
function fold(text) {
  return text.toLowerCase().replaceAll("ς", "σ");
}

function sourceOffsets(path, folded) {
  if (path.length === folded.length) return null;
  const offsets = [];
  let start = 0;
  for (const char of path) {
    const end = start + char.length;
    for (let i = 0; i < fold(char).length; i++) offsets.push([start, end]);
    start = end;
  }
  return offsets;
}

function fuzzy(path, folded, characters, start, offsets) {
  let position = start, consecutive = 0, boundaries = 0, gaps = 0;
  const ranges = [];
  for (const char of characters) {
    const at = folded.indexOf(char, position);
    if (at < 0) return null;
    position = at + char.length;
    const from = offsets?.[at][0] ?? at, to = offsets?.[position - 1][1] ?? position;
    const previous = ranges.at(-1);
    if (previous && previous[1] >= from) {
      if (previous[1] === from) consecutive++;
      previous[1] = to;
    } else {
      if (previous) gaps += from - previous[1];
      ranges.push([from, to]);
    }
    if (from === 0 || "/\\._- ".includes(path[from - 1]) ||
        (/\p{Ll}$/u.test(path.slice(Math.max(0, from - 2), from)) && /^\p{Lu}/u.test(path.slice(from, from + 2)))) {
      boundaries++;
    }
  }
  return { ranges, consecutive, boundaries, gaps, start: ranges[0][0] - (offsets?.[start][0] ?? start) };
}

function match(path, query, characters) {
  const start = path.lastIndexOf("/") + 1;
  const folded = fold(path);
  const offsets = sourceOffsets(path, folded);
  const nameStart = offsets ? folded.lastIndexOf("/") + 1 : start;
  const inName = folded.indexOf(query, nameStart);
  const at = inName >= 0 ? inName : folded.indexOf(query);
  if (at >= 0) {
    const end = at + query.length;
    const tier = inName < 0 ? 2 : inName === nameStart && end === folded.length ? 0 : 1;
    return { path, tier, from: offsets?.[at][0] ?? at, to: offsets?.[end - 1][1] ?? end };
  }
  const name = fuzzy(path, folded, characters, nameStart, offsets);
  if (name) return { path, tier: 3, ...name };
  if (nameStart === 0) return null;
  const anywhere = fuzzy(path, folded, characters, 0, offsets);
  return anywhere && { path, tier: 4, ...anywhere };
}

function compare(a, b) {
  return a.tier - b.tier ||
    (a.tier >= 3 && (b.consecutive - a.consecutive || b.boundaries - a.boundaries || a.gaps - b.gaps || a.start - b.start)) ||
    a.path.length - b.path.length || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export function rankPaths(loaded, index, query, limit) {
  if (!query) return [];
  query = fold(query);
  const characters = [...query], paths = new Set(loaded), matches = [];
  for (const path of index) paths.add(path);
  for (const path of paths) {
    const result = match(path, query, characters);
    if (result) matches.push(result);
  }
  return matches.sort(compare).slice(0, limit).map(({ path, ranges, from, to }) => ({ path, ranges: ranges ?? [[from, to]] }));
}

// Slice a section of the original path while keeping adjacent highlights together.
export function matchSegments(path, ranges, start, end) {
  const segments = [];
  let cursor = start;
  for (const [from, to] of ranges) {
    const left = Math.max(start, from), right = Math.min(end, to);
    if (left >= right) continue;
    if (cursor < left) segments.push({ text: path.slice(cursor, left), matched: false });
    segments.push({ text: path.slice(left, right), matched: true });
    cursor = right;
  }
  if (cursor < end) segments.push({ text: path.slice(cursor, end), matched: false });
  return segments;
}
