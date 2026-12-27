import type { z } from 'zod';
import { getGeminiModel, requireGeminiApiKey } from '../config/env.js';

const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_GEMINI_TIMEOUT_MS = 12_000;

export type GeminiErrorCode =
  | 'CONFIG_ERROR'
  | 'TIMEOUT'
  | 'QUOTA_EXCEEDED'
  | 'UNAVAILABLE'
  | 'MALFORMED_RESPONSE';

export class GeminiServiceError extends Error {
  readonly code: GeminiErrorCode;
  readonly httpStatus?: number;

  constructor(message: string, code: GeminiErrorCode, httpStatus?: number) {
    super(message);
    this.name = 'GeminiServiceError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface StructuredGeminiRequest<TSchema extends z.ZodType> {
  systemInstruction: string;
  userPrompt: string;
  schema: TSchema;
  responseJsonSchema?: Record<string, unknown>;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

export interface StructuredGeminiResult<T> {
  data: T;
  model: string;
  latencyMs: number;
}

export interface GeminiService {
  getModel(): string;
  generateStructuredJson<TSchema extends z.ZodType>(
    request: StructuredGeminiRequest<TSchema>,
  ): Promise<StructuredGeminiResult<z.infer<TSchema>>>;
}

export interface GeminiServiceOptions {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
      }>;
    };
    finishReason?: string;
  }>;
  promptFeedback?: {
    blockReason?: string;
  };
}

/**
 * Create a reusable Gemini REST API service with request timeouts,
 * structured Zod response validation, and secret-safe error handling.
 */
export function createGeminiService(
  options: GeminiServiceOptions = {},
): GeminiService {
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;

  const resolveModel = (): string => options.model ?? getGeminiModel();
  const resolveApiKey = (): string => {
    try {
      return options.apiKey ?? requireGeminiApiKey();
    } catch {
      throw new GeminiServiceError(
        'Gemini API key is not configured',
        'CONFIG_ERROR',
      );
    }
  };

  return {
    getModel: resolveModel,

    async generateStructuredJson<TSchema extends z.ZodType>(
      request: StructuredGeminiRequest<TSchema>,
    ): Promise<StructuredGeminiResult<z.infer<TSchema>>> {
      const apiKey = resolveApiKey();
      const model = resolveModel();
      const timeoutMs = request.timeoutMs ?? defaultTimeoutMs;
      const url = `${GEMINI_API_BASE_URL}/models/${encodeURIComponent(model)}:generateContent`;

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      const startedAt = Date.now();

      try {
        const generationConfig: Record<string, unknown> = {
          responseMimeType: 'application/json',
          temperature: request.temperature ?? 0,
          maxOutputTokens: request.maxOutputTokens ?? 256,
        };
        if (request.responseJsonSchema) {
          generationConfig.responseJsonSchema = request.responseJsonSchema;
        }

        const response = await fetchFn(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: request.systemInstruction }],
            },
            contents: [
              {
                role: 'user',
                parts: [{ text: request.userPrompt }],
              },
            ],
            generationConfig,
          }),
          signal: controller.signal,
        });

        const latencyMs = Date.now() - startedAt;

        if (!response.ok) {
          if (response.status === 429) {
            throw new GeminiServiceError(
              'Gemini API quota or rate limit exceeded',
              'QUOTA_EXCEEDED',
              429,
            );
          }
          throw new GeminiServiceError(
            `Gemini API returned HTTP ${response.status}`,
            'UNAVAILABLE',
            response.status,
          );
        }

        let payload: GeminiGenerateContentResponse;
        try {
          payload = (await response.json()) as GeminiGenerateContentResponse;
        } catch {
          throw new GeminiServiceError(
            'Gemini API returned invalid JSON envelope',
            'MALFORMED_RESPONSE',
          );
        }

        const candidate = payload.candidates?.[0];
        const rawText = candidate?.content?.parts
          ?.map((part) => part.text ?? '')
          .join('')
          .trim();

        if (!rawText) {
          throw new GeminiServiceError(
            'Gemini API returned an empty response',
            'MALFORMED_RESPONSE',
          );
        }

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawText);
        } catch {
          throw new GeminiServiceError(
            'Gemini API output was not valid JSON',
            'MALFORMED_RESPONSE',
          );
        }

        const validated = request.schema.safeParse(parsedJson);
        if (!validated.success) {
          throw new GeminiServiceError(
            'Gemini API output failed schema validation',
            'MALFORMED_RESPONSE',
          );
        }

        return {
          data: validated.data,
          model,
          latencyMs,
        };
      } catch (error) {
        if (error instanceof GeminiServiceError) {
          throw error;
        }
        if (timedOut) {
          throw new GeminiServiceError(
            `Gemini API request timed out after ${timeoutMs}ms`,
            'TIMEOUT',
          );
        }
        throw new GeminiServiceError(
          'Gemini API request failed',
          'UNAVAILABLE',
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export const geminiService = createGeminiService();
