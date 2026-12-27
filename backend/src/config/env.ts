import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const envFilePath = path.resolve(currentDir, '../../.env');

dotenv.config({ path: envFilePath, quiet: true });

const emptyToUndefined = (value: unknown): unknown => {
  if (typeof value === 'string' && value.trim() === '') {
    return undefined;
  }
  return value;
};

const optionalNonEmptyString = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(1).optional(),
);

const envSchema = z.object({
  PORT: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(65535).default(4000),
  ),
  NODE_ENV: z.preprocess(
    emptyToUndefined,
    z.enum(['development', 'test', 'production']).default('development'),
  ),
  DATABASE_URL: optionalNonEmptyString,
  DATABASE_URL_UNPOOLED: optionalNonEmptyString,
  JWT_SECRET: optionalNonEmptyString,
  JWT_EXPIRES_IN: z.preprocess(
    emptyToUndefined,
    z.string().trim().min(1).default('24h'),
  ),
  GEMINI_API_KEY: optionalNonEmptyString,
  GEMINI_MODEL: optionalNonEmptyString,
  FRONTEND_URL: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .url()
      .refine((url) => !url.includes('*'), {
        message: 'Wildcard origins are not permitted',
      })
      .default('http://localhost:5174'),
  ),
  SIMULATOR_INTERVAL_MS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(100).max(300000).default(2500),
  ),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Parse and validate an environment variable map without exposing secret values in error messages.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  return result.data;
}

export const DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite';

export const env: Env = parseEnv(process.env);

type CredentialKey =
  | 'DATABASE_URL'
  | 'DATABASE_URL_UNPOOLED'
  | 'JWT_SECRET'
  | 'GEMINI_API_KEY';

function requireCredential(key: CredentialKey, config: Env = env): string {
  const value = config[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

/**
 * Retrieve DATABASE_URL or fail securely if unconfigured.
 */
export function requireDatabaseUrl(config: Env = env): string {
  return requireCredential('DATABASE_URL', config);
}

/**
 * Retrieve DATABASE_URL_UNPOOLED or fail securely if unconfigured.
 */
export function requireDatabaseUrlUnpooled(config: Env = env): string {
  return requireCredential('DATABASE_URL_UNPOOLED', config);
}

/**
 * Retrieve JWT_SECRET or fail securely if unconfigured.
 */
export function requireJwtSecret(config: Env = env): string {
  return requireCredential('JWT_SECRET', config);
}

/**
 * Retrieve GEMINI_API_KEY or fail securely if unconfigured.
 */
export function requireGeminiApiKey(config: Env = env): string {
  return requireCredential('GEMINI_API_KEY', config);
}

/**
 * Return configured Gemini model or the default low-latency Flash-Lite model.
 */
export function getGeminiModel(config: Env = env): string {
  return config.GEMINI_MODEL ?? DEFAULT_GEMINI_MODEL;
}
