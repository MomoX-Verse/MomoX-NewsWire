/**
 * MomoX NewsWire v1.0 — Structured Logger with Secret Redaction
 * Ensures bot tokens, webhook secrets, and auth headers are never leaked in logs.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

// Matches Telegram bot tokens like 123456789:ABCdefGHI_jklMNOpqr-1234567890
const BOT_TOKEN_PATTERN = /\b\d{6,12}:[A-Za-z0-9_-]{25,60}\b/g;
const BOT_URL_PATTERN = /\/bot\d{6,12}:[A-Za-z0-9_-]{25,60}\//g;

export function redactSecrets(input: string, extraSecrets: string[] = []): string {
  let out = input
    .replace(BOT_URL_PATTERN, '/bot[REDACTED]/')
    .replace(BOT_TOKEN_PATTERN, '[REDACTED_TOKEN]');

  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

function sanitizeValue(value: unknown, extraSecrets: string[]): unknown {
  if (typeof value === 'string') {
    return redactSecrets(value, extraSecrets);
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSecrets(value.message, extraSecrets),
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, extraSecrets));
  }
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (
        lower.includes('token') ||
        lower.includes('secret') ||
        lower.includes('password') ||
        lower.includes('authorization')
      ) {
        clean[k] = '[REDACTED]';
      } else {
        clean[k] = sanitizeValue(v, extraSecrets);
      }
    }
    return clean;
  }
  return value;
}

export class Logger {
  private readonly minLevel: number;
  private readonly secrets: string[];

  constructor(level: string = 'info', secrets: string[] = []) {
    const normalized = (level.toLowerCase() as LogLevel) in LEVEL_PRIORITY
      ? (level.toLowerCase() as LogLevel)
      : 'info';
    this.minLevel = LEVEL_PRIORITY[normalized];
    this.secrets = secrets.filter((s) => Boolean(s && s.length >= 6));
  }

  private emit(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_PRIORITY[level] < this.minLevel) {
      return;
    }
    const entry: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      msg: redactSecrets(message, this.secrets),
    };
    if (meta && Object.keys(meta).length > 0) {
      entry.meta = sanitizeValue(meta, this.secrets);
    }
    const line = JSON.stringify(entry);
    if (level === 'error') {
      console.error(line);
    } else if (level === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    this.emit('debug', message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.emit('info', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    this.emit('warn', message, meta);
  }

  error(message: string, meta?: Record<string, unknown>): void {
    this.emit('error', message, meta);
  }
}
