import { describe, expect, it } from 'vitest';
import { aria2Command, curlCommand } from '../src/core/cli';

describe('I-8 (v0.7.0) — the CLI escape-hatch snippets', () => {
  it('curl follows redirects and resumes, naming the file when known', () => {
    expect(curlCommand('https://cdn.example/f.zip')).toBe(
      "curl -L -C - 'https://cdn.example/f.zip'",
    );
    expect(curlCommand('https://cdn.example/f.zip', 'f.zip')).toBe(
      "curl -L -C - -o 'f.zip' 'https://cdn.example/f.zip'",
    );
  });

  it('aria2c resumes with four connections', () => {
    expect(aria2Command('https://cdn.example/f.zip')).toBe(
      "aria2c -c -x4 'https://cdn.example/f.zip'",
    );
  });

  it('embedded single quotes are escaped — the snippet must survive a paste', () => {
    expect(curlCommand("https://x.example/it's.zip")).toBe(
      "curl -L -C - 'https://x.example/it'\\''s.zip'",
    );
    expect(aria2Command("https://x.example/it's.zip")).toBe(
      "aria2c -c -x4 'https://x.example/it'\\''s.zip'",
    );
  });
});
