import { z } from 'zod';

export const ASK_MAX_QUESTION_LENGTH = 300;

export const askQuestionSchema = z.object({
  question: z
    .string({ error: 'Question is required' })
    .trim()
    .min(1, 'Question cannot be empty')
    .max(
      ASK_MAX_QUESTION_LENGTH,
      `Question must be at most ${ASK_MAX_QUESTION_LENGTH} characters`,
    ),
});

export type AskQuestionInput = z.infer<typeof askQuestionSchema>;
