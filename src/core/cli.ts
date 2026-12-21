/**
 * I-8 (v0.7.0): the power-user escape hatch — copy a stalled download as
 * a resumable command line. `curl -L -C -` (follow redirects, continue
 * where the partial file left off) and `aria2c -c -x4` (resume, four
 * connections) both match what Unstall's ladder would attempt, but with
 * tools that see the whole machine. Built from the CANONICAL entry URL
 * (`item.url`) — the F8 ladder's experience: the redirect target alone
 * often 403s without the session context the entry link carries.
 *
 * Caveat surfaced in the popup next to the buttons: these work best for
 * public/direct links. Authenticated links need cookies the command line
 * does not have.
 */

/** POSIX single-quote wrapping ('…' with embedded quotes escaped). */
function q(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** `curl -L -C - [-o 'name'] 'url'` — resume-capable, redirect-following. */
export function curlCommand(url: string, filename?: string): string {
  const out = filename ? ` -o ${q(filename)}` : '';
  return `curl -L -C -${out} ${q(url)}`;
}

/** `aria2c -c -x4 'url'` — resume with four connections. */
export function aria2Command(url: string): string {
  return `aria2c -c -x4 ${q(url)}`;
}
