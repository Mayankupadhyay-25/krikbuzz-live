import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { env, requireJwtSecret } from '../config/env.js';
import {
  postgresUserRepository,
  type UserRepository,
} from '../repositories/user.repository.js';
import type { AuthResponse, SafeUser, UserRecord } from '../types/auth.types.js';
import { BCRYPT_MAX_PASSWORD_BYTES, type LoginInput, type SignupInput } from '../utils/auth.validation.js';
import { AppError } from '../utils/errors.js';

export const BCRYPT_WORK_FACTOR = 12;
export const JWT_ALGORITHM = 'HS256' as const;

let dummyPasswordHashPromise: Promise<string> | null = null;

function getDummyPasswordHash(): Promise<string> {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = bcrypt.hash(
      crypto.randomBytes(32).toString('hex'),
      BCRYPT_WORK_FACTOR,
    );
  }
  return dummyPasswordHashPromise;
}

/**
 * Strip sensitive fields (such as password hashes) before returning user objects.
 */
export function serializeUser(
  user: Pick<UserRecord | SafeUser, 'id' | 'email' | 'name' | 'role'>,
): SafeUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  };
}

/**
 * Hash a plaintext password with bcrypt after enforcing the 72-byte limit.
 */
export async function hashPassword(password: string): Promise<string> {
  if (Buffer.byteLength(password, 'utf8') > BCRYPT_MAX_PASSWORD_BYTES) {
    throw AppError.badRequest(
      `Password must not exceed ${BCRYPT_MAX_PASSWORD_BYTES} bytes`,
    );
  }
  return bcrypt.hash(password, BCRYPT_WORK_FACTOR);
}

/**
 * Compare a plaintext password against a stored bcrypt hash.
 */
export async function verifyPassword(
  password: string,
  passwordHash: string,
): Promise<boolean> {
  if (Buffer.byteLength(password, 'utf8') > BCRYPT_MAX_PASSWORD_BYTES) {
    return false;
  }
  return bcrypt.compare(password, passwordHash);
}

/**
 * Sign a JWT access token containing only the user ID as subject.
 */
export function signAccessToken(userId: string): string {
  const secret = requireJwtSecret();
  const options: SignOptions = {
    subject: userId,
    algorithm: JWT_ALGORITHM,
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  };
  return jwt.sign({}, secret, options);
}

/**
 * Verify a JWT access token using the explicitly allowed signing algorithm and return its subject.
 */
export function verifyAccessToken(token: string): string {
  const secret = requireJwtSecret();

  try {
    const decoded = jwt.verify(token, secret, {
      algorithms: [JWT_ALGORITHM],
    });

    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      typeof decoded.sub !== 'string' ||
      decoded.sub.trim().length === 0
    ) {
      throw AppError.unauthorized('Invalid authentication token');
    }

    return decoded.sub;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw AppError.unauthorized('Invalid or expired authentication token');
  }
}

export interface AuthService {
  signup(input: SignupInput): Promise<AuthResponse>;
  login(input: LoginInput): Promise<AuthResponse>;
  hashPassword(password: string): Promise<string>;
}

/**
 * Build an authentication service backed by the given user repository.
 */
export function createAuthService(
  userRepository: UserRepository = postgresUserRepository,
): AuthService {
  return {
    hashPassword,

    async signup(input: SignupInput): Promise<AuthResponse> {
      const normalizedEmail = input.email.trim().toLowerCase();
      const existing = await userRepository.findByEmail(normalizedEmail);
      if (existing) {
        throw AppError.conflict('An account with this email already exists');
      }

      const passwordHash = await hashPassword(input.password);
      const createdUser = await userRepository.createFanUser({
        email: normalizedEmail,
        passwordHash,
        name: input.name.trim(),
      });

      return {
        token: signAccessToken(createdUser.id),
        user: serializeUser(createdUser),
      };
    },

    async login(input: LoginInput): Promise<AuthResponse> {
      const normalizedEmail = input.email.trim().toLowerCase();
      const user = await userRepository.findByEmail(normalizedEmail);

      // Always execute a bcrypt comparison to mitigate email-enumeration timing leaks.
      const hashToCheck = user ? user.passwordHash : await getDummyPasswordHash();
      const passwordMatches = await verifyPassword(input.password, hashToCheck);

      if (!user || !passwordMatches) {
        throw AppError.unauthorized('Invalid email or password');
      }

      return {
        token: signAccessToken(user.id),
        user: serializeUser(user),
      };
    },
  };
}

export const authService = createAuthService();
