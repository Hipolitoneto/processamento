type LogLevel = 'info' | 'warn' | 'error' | 'debug';

/**
 * Logger minimalista com prefixo de escopo. Mantém-se intencionalmente
 * simples (sem dependência externa) para reduzir overhead no hot-path
 * do streaming/processamento. Em produção pode-se trocar por pino/winston.
 */
export function createLogger(scope: string) {
  const write = (level: LogLevel, message: string, meta?: unknown) => {
    const timestamp = new Date().toISOString();
    const payload = meta !== undefined ? ` ${safeStringify(meta)}` : '';
    const line = `[${timestamp}] [${level.toUpperCase()}] [${scope}] ${message}${payload}`;

    if (level === 'error') {
      console.error(line);
    } else if (level === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
  };

  return {
    info: (message: string, meta?: unknown) => write('info', message, meta),
    warn: (message: string, meta?: unknown) => write('warn', message, meta),
    error: (message: string, meta?: unknown) => write('error', message, meta),
    debug: (message: string, meta?: unknown) => {
      if (process.env.LOG_LEVEL === 'debug') {
        write('debug', message, meta);
      }
    },
  };
}

function safeStringify(value: unknown): string {
  try {
    if (value instanceof Error) {
      return JSON.stringify({ name: value.name, message: value.message, stack: value.stack });
    }
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
