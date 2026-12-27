import { describe, expect, it } from 'vitest';
import {
  parseEnv,
  requireDatabaseUrl,
  requireDatabaseUrlUnpooled,
  requireJwtSecret,
} from '../src/config/env.js';

describe('backend environment configuration', () => {
  it('loads defaults and allows missing credentials during initialization', () => {
    const parsed = parseEnv({});

    expect(parsed.PORT).toBe(4000);
    expect(parsed.NODE_ENV).toBe('development');
    expect(parsed.JWT_EXPIRES_IN).toBe('24h');
    expect(parsed.FRONTEND_URL).toBe('http://localhost:5174');
    expect(parsed.SIMULATOR_INTERVAL_MS).toBe(2500);
    expect(parsed.DATABASE_URL).toBeUndefined();
    expect(parsed.JWT_SECRET).toBeUndefined();
    expect(parsed.GEMINI_API_KEY).toBeUndefined();
    expect(parsed.GEMINI_MODEL).toBeUndefined();
  });

  it('treats empty string variables from .env templates as unset', () => {
    const parsed = parseEnv({
      PORT: '',
      NODE_ENV: 'test',
      DATABASE_URL: '   ',
      JWT_SECRET: '',
      GEMINI_API_KEY: '',
      GEMINI_MODEL: '',
      SIMULATOR_INTERVAL_MS: '',
    });

    expect(parsed.PORT).toBe(4000);
    expect(parsed.NODE_ENV).toBe('test');
    expect(parsed.DATABASE_URL).toBeUndefined();
    expect(parsed.JWT_SECRET).toBeUndefined();
    expect(parsed.SIMULATOR_INTERVAL_MS).toBe(2500);
  });

  it('validates port and simulator interval bounds', () => {
    expect(() => parseEnv({ PORT: '0' })).toThrow(/PORT/);
    expect(() => parseEnv({ PORT: '70000' })).toThrow(/PORT/);
    expect(() => parseEnv({ PORT: 'not-a-port' })).toThrow(/PORT/);
    expect(() => parseEnv({ SIMULATOR_INTERVAL_MS: '50' })).toThrow(/SIMULATOR_INTERVAL_MS/);
    expect(() => parseEnv({ SIMULATOR_INTERVAL_MS: '-100' })).toThrow(/SIMULATOR_INTERVAL_MS/);
  });

  it('rejects wildcard FRONTEND_URL values and never leaks secrets in errors', () => {
    const secret = 'super-secret-jwt-value-12345';
    expect(() =>
      parseEnv({
        FRONTEND_URL: '*',
        JWT_SECRET: secret,
        PORT: 'invalid',
      }),
    ).toThrowError(expect.objectContaining({
      message: expect.not.stringContaining(secret),
    }));
  });

  it('fails securely when required database or JWT credentials are missing', () => {
    const emptyConfig = parseEnv({});

    expect(() => requireDatabaseUrl(emptyConfig)).toThrow(/DATABASE_URL/);
    expect(() => requireDatabaseUrlUnpooled(emptyConfig)).toThrow(/DATABASE_URL_UNPOOLED/);
    expect(() => requireJwtSecret(emptyConfig)).toThrow(/JWT_SECRET/);

    const configured = parseEnv({
      DATABASE_URL: 'postgres://localhost:5432/krikbuzz',
      DATABASE_URL_UNPOOLED: 'postgres://localhost:5432/krikbuzz_direct',
      JWT_SECRET: 'test-secret',
    });

    expect(requireDatabaseUrl(configured)).toBe('postgres://localhost:5432/krikbuzz');
    expect(requireDatabaseUrlUnpooled(configured)).toBe(
      'postgres://localhost:5432/krikbuzz_direct',
    );
    expect(requireJwtSecret(configured)).toBe('test-secret');
  });
});
