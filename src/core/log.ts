/** Tiny leveled logger. Verbose output only in dev builds. */

export interface Logger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export function logger(scope: string): Logger {
  const tag = `unstall[${scope}]`;
  const verbose = import.meta.env.DEV;
  return {
    debug: (...args: unknown[]) => {
      if (verbose) console.debug(tag, ...args);
    },
    info: (...args: unknown[]) => console.info(tag, ...args),
    warn: (...args: unknown[]) => console.warn(tag, ...args),
    error: (...args: unknown[]) => console.error(tag, ...args),
  };
}
