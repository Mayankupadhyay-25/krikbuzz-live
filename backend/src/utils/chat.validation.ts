import { z } from 'zod';

export const CHAT_MAX_MESSAGE_LENGTH = 500;
export const CHAT_DEFAULT_HISTORY_LIMIT = 50;
export const CHAT_MAX_HISTORY_LIMIT = 100;

export const createChatMessageSchema = z.object({
  text: z
    .string({ error: 'Message text is required' })
    .trim()
    .min(1, 'Message text cannot be empty')
    .max(
      CHAT_MAX_MESSAGE_LENGTH,
      `Message text must be at most ${CHAT_MAX_MESSAGE_LENGTH} characters`,
    ),
});

export type CreateChatMessageInput = z.infer<typeof createChatMessageSchema>;
