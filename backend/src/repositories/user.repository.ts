import { query } from '../config/database.js';
import type { UserRecord, UserRole } from '../types/auth.types.js';
import { AppError } from '../utils/errors.js';

export interface CreateUserInput {
  email: string;
  passwordHash: string;
  name: string;
}

export interface UserRepository {
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  createFanUser(input: CreateUserInput): Promise<UserRecord>;
  createAdminUser(input: CreateUserInput): Promise<UserRecord>;
  getUserRoleById(id: string): Promise<UserRole | null>;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: UserRole;
  created_at: Date;
  updated_at: Date;
}

const USER_SELECT_COLUMNS =
  'id, email, name, password_hash, role, created_at, updated_at';

function mapRowToUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.password_hash,
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const maybeCode = (error as { code?: unknown }).code;
  if (maybeCode === '23505') {
    return true;
  }
  // database.ts wraps pg errors with `(code: 23505)` in the message
  if (error instanceof Error && error.message.includes('(code: 23505)')) {
    return true;
  }
  return false;
}

async function insertUserWithRole(
  input: CreateUserInput,
  role: UserRole,
): Promise<UserRecord> {
  const normalizedEmail = input.email.trim().toLowerCase();

  try {
    const result = await query<UserRow>(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ($1, $2, $3, $4)
       RETURNING ${USER_SELECT_COLUMNS}`,
      [normalizedEmail, input.passwordHash, input.name.trim(), role],
    );

    const created = result.rows[0];
    if (!created) {
      throw new Error('Failed to create user record');
    }
    return mapRowToUser(created);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw AppError.conflict('An account with this email already exists');
    }
    throw error;
  }
}

export const postgresUserRepository: UserRepository = {
  async findByEmail(email: string): Promise<UserRecord | null> {
    const normalizedEmail = email.trim().toLowerCase();
    const result = await query<UserRow>(
      `SELECT ${USER_SELECT_COLUMNS}
       FROM users
       WHERE email = $1`,
      [normalizedEmail],
    );

    const row = result.rows[0];
    return row ? mapRowToUser(row) : null;
  },

  async findById(id: string): Promise<UserRecord | null> {
    const result = await query<UserRow>(
      `SELECT ${USER_SELECT_COLUMNS}
       FROM users
       WHERE id = $1`,
      [id],
    );

    const row = result.rows[0];
    return row ? mapRowToUser(row) : null;
  },

  async createFanUser(input: CreateUserInput): Promise<UserRecord> {
    return insertUserWithRole(input, 'fan');
  },

  async createAdminUser(input: CreateUserInput): Promise<UserRecord> {
    return insertUserWithRole(input, 'admin');
  },

  async getUserRoleById(id: string): Promise<UserRole | null> {
    const result = await query<{ role: UserRole }>(
      `SELECT role
       FROM users
       WHERE id = $1`,
      [id],
    );

    return result.rows[0]?.role ?? null;
  },
};
