const MENTION_PATTERN = /(?:^|[^A-Za-z0-9-])@([a-z][a-z0-9-]{1,31})(?=$|[^A-Za-z0-9-])/g;

/**
 * Parses @handle mentions returning UTF-16 character offsets (`start`..`end`)
 * compatible with JS strings and Swift NSString/UTF16 offsets.
 */
export function parseMentions(text) {
  if (!text) return [];
  const spans = [];
  MENTION_PATTERN.lastIndex = 0;
  let match;
  while ((match = MENTION_PATTERN.exec(text)) !== null) {
    const handle = match[1];
    const token = `@${handle}`;
    const start = match[0].length - token.length + match.index;
    const end = start + token.length;
    spans.push({ handle, start, end });
  }
  return spans;
}
