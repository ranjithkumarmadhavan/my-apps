// Tags in notes are written as "@Name" in the text; the matching member ids are what gets saved.

const letter = /[\p{L}\p{N}]/u;

/**
 * Splits text into strings and { tag, ids } pieces for every "@Name" of a given member. Longer names win
 * ("@Arun Kumar" over "@Arun"), and people who share a name are all tagged.
 */
export function splitTags(text, members) {
  const names = [...new Set(members.map((m) => m.name))].sort((a, b) => b.length - a.length);
  const lower = text.toLowerCase();
  const out = [];
  let last = 0;
  let at = text.indexOf('@');
  while (at !== -1) {
    const name = names.find((n) => {
      const end = at + 1 + n.length;
      return lower.startsWith(n.toLowerCase(), at + 1) && !letter.test(String.fromCodePoint(text.codePointAt(end) ?? 32));
    });
    // "me@arun.com" isn't a tag
    if (name && !(at > 0 && letter.test(text[at - 1]))) {
      const end = at + 1 + name.length;
      if (at > last) out.push(text.slice(last, at));
      out.push({ tag: text.slice(at, end), ids: members.filter((m) => m.name === name).map((m) => m.id) });
      last = end;
      at = text.indexOf('@', end);
    } else at = text.indexOf('@', at + 1);
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export const taggedIds = (text, members) => [...new Set(splitTags(text, members).flatMap((p) => p.ids ?? []))];

/** The "@par" being typed right before the caret, or null. */
export function typingTag(text, caret) {
  const m = /(?:^|[^\p{L}\p{N}])@([^@\n]{0,30})$/u.exec(text.slice(0, caret));
  return m ? { query: m[1].toLowerCase(), start: caret - m[1].length - 1 } : null;
}
