import crypto from 'node:crypto';
import { query } from '../config/database.js';
import type { ChatMessagePayload } from '../simulator/events.js';
import { AppError } from '../utils/errors.js';

export type ChatMessageRecord = ChatMessagePayload;

export interface CreateChatMessageParams {
  matchId: string;
  userId: string;
  text: string;
}

export interface ChatRepository {
  createMessage(params: CreateChatMessageParams): Promise<ChatMessageRecord>;
  getRecentMessages(matchId: string, limit?: number): Promise<ChatMessageRecord[]>;
}

interface ChatRow {
  id: string;
  match_id: string;
  user_id: string;
  sender_name: string;
  message_text: string;
  created_at: Date;
}

function mapChatRow(row: ChatRow): ChatMessageRecord {
  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    senderName: row.sender_name,
    text: row.message_text,
    timestamp: row.created_at.toISOString(),
  };
}

function isForeignKeyViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  if ((error as { code?: unknown }).code === '23503') {
    return true;
  }
  return error instanceof Error && error.message.includes('(code: 23503)');
}

export const postgresChatRepository: ChatRepository = {
  async createMessage({
    matchId,
    userId,
    text,
  }: CreateChatMessageParams): Promise<ChatMessageRecord> {
    try {
      const result = await query<ChatRow>(
        `WITH inserted AS (
           INSERT INTO chat_messages (id, match_id, user_id, message_text)
           VALUES ($1, $2, $3, $4)
           RETURNING id, match_id, user_id, message_text, created_at
         )
         SELECT
           i.id,
           i.match_id,
           i.user_id,
           u.name AS sender_name,
           i.message_text,
           i.created_at
         FROM inserted i
         INNER JOIN users u ON u.id = i.user_id`,
        [crypto.randomUUID(), matchId, userId, text.trim()],
      );

      const row = result.rows[0];
      if (!row) {
        throw new Error('Failed to persist chat message');
      }
      return mapChatRow(row);
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw AppError.notFound(`Match "${matchId}" not found`);
      }
      throw error;
    }
  },

  async getRecentMessages(
    matchId: string,
    limit = 50,
  ): Promise<ChatMessageRecord[]> {
    const result = await query<ChatRow>(
      `SELECT id, match_id, user_id, sender_name, message_text, created_at
       FROM (
         SELECT
           c.id,
           c.match_id,
           c.user_id,
           u.name AS sender_name,
           c.message_text,
           c.created_at
         FROM chat_messages c
         INNER JOIN users u ON u.id = c.user_id
         WHERE c.match_id = $1
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT $2
       ) recent
       ORDER BY created_at ASC, id ASC`,
      [matchId, limit],
    );

    return result.rows.map(mapChatRow);
  },
};
