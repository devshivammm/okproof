// GitHub autolinks reference-shaped text such as #123, GH-123, owner/repo#123,
// commit hashes and bare URLs. Render untrusted display tokens as literal code,
// not Markdown syntax. This is a local formatting mitigation: no claim about
// GitHub's server-side notification or backlink processing is made.
//
// The matcher never builds a regexp from input. Owner/repo and tag pieces are
// bounded, URL/digit runs are consumed once, and recognized tokens exclude
// literal backticks, pipes, line breaks and backslashes.
const REFERENCE = /\[okproof:[\w-]{1,100}\.[a-z0-9-]{1,100}#(?:[0-9a-f]{8}|[0-9a-f]{4})\]|(?:https?:\/\/|www\.)[^\s<>\[\]()`|\\]+|&#(?:\d{1,40}|x[0-9a-f]{1,40});|(?:[a-z0-9-]{1,39}\/[a-z0-9._-]{1,100})?#\d+|\bGH-\d+\b|\b[0-9a-f]{7,64}\b/gi;

/** Input must already have the caller's existing control-character normalization. */
export function literalMarkdownReferences(text: string, escapeText: (value: string) => string): string {
  let end = 0;
  let pending: { start: number; end: number } | undefined;
  const chunks: string[] = [];
  const flush = (): void => {
    if (!pending) return;
    chunks.push(escapeText(text.slice(end, pending.start)), '`', text.slice(pending.start, pending.end), '`');
    end = pending.end;
    pending = undefined;
  };
  for (const match of text.matchAll(REFERENCE)) {
    const start = match.index;
    const finish = start + match[0].length;
    // Adjacent tokens need one delimiter pair, not two backticks in the middle.
    if (pending?.end === start) pending.end = finish;
    else {
      flush();
      pending = { start, end: finish };
    }
  }
  flush();
  chunks.push(escapeText(text.slice(end)));
  return chunks.join('');
}
