import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { env, requireJwtSecret } from '../src/config/env.js';
import { createAuthMiddleware } from '../src/middleware/auth.middleware.js';
import { errorHandler } from '../src/middleware/error.middleware.js';
import type {
  CreateUserInput,
  UserRepository,
} from '../src/repositories/user.repository.js';
import { createAuthRouter } from '../src/routes/auth.routes.js';
import { provisionAdminAccount } from '../src/scripts/createAdmin.js';
import { createAuthService } from '../src/services/auth.service.js';
import type { UserRecord, UserRole } from '../src/types/auth.types.js';
import { AppError } from '../src/utils/errors.js';

function createInMemoryUserRepository(initialUsers: UserRecord[] = []) {
  const usersById = new Map<string, UserRecord>();
  const usersByEmail = new Map<string, UserRecord>();

  for (const user of initialUsers) {
    usersById.set(user.id, { ...user });
    usersByEmail.set(user.email, { ...user });
  }

  let delayNextFind = false;

  const insert = (input: CreateUserInput, role: UserRole): UserRecord => {
    const email = input.email.trim().toLowerCase();
    if (usersByEmail.has(email)) {
      throw AppError.conflict('An account with this email already exists');
    }

    const now = new Date();
    const record: UserRecord = {
      id: crypto.randomUUID(),
      email,
      name: input.name.trim(),
      passwordHash: input.passwordHash,
      role,
      createdAt: now,
      updatedAt: now,
    };
    usersById.set(record.id, record);
    usersByEmail.set(record.email, record);
    return { ...record };
  };

  const repo: UserRepository = {
    async findByEmail(email: string) {
      if (delayNextFind) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      const user = usersByEmail.get(email.trim().toLowerCase());
      return user ? { ...user } : null;
    },
    async findById(id: string) {
      const user = usersById.get(id);
      return user ? { ...user } : null;
    },
    async createFanUser(input: CreateUserInput) {
      return insert(input, 'fan');
    },
    async createAdminUser(input: CreateUserInput) {
      return insert(input, 'admin');
    },
    async getUserRoleById(id: string) {
      return usersById.get(id)?.role ?? null;
    },
  };

  return {
    repo,
    setDelayNextFind(enabled: boolean) {
      delayNextFind = enabled;
    },
    setUserRole(id: string, role: UserRole) {
      const user = usersById.get(id);
      if (user) {
        user.role = role;
      }
    },
    deleteUser(id: string) {
      const user = usersById.get(id);
      if (user) {
        usersById.delete(id);
        usersByEmail.delete(user.email);
      }
    },
    getRawByEmail(email: string) {
      return usersByEmail.get(email.trim().toLowerCase());
    },
  };
}

function createTestHarness() {
  const store = createInMemoryUserRepository();
  const authService = createAuthService(store.repo);
  const authMiddleware = createAuthMiddleware(store.repo);

  const app = express();
  app.set('trust proxy', false);
  app.use(express.json({ limit: '100kb' }));
  app.use('/api/auth', createAuthRouter({ authService, authMiddleware }));
  app.get(
    '/api/test-admin',
    authMiddleware.requireAuth,
    authMiddleware.requireAdmin,
    (req: Request, res: Response) => {
      res.status(200).json({ ok: true, user: req.user });
    },
  );
  app.use(errorHandler);

  return { app, store };
}

beforeAll(() => {
  if (!env.JWT_SECRET) {
    (env as { JWT_SECRET?: string }).JWT_SECRET =
      'test-only-fallback-secret-for-unit-tests';
  }
});

describe('Authentication and role enforcement', () => {
  it('signs up a fan user with normalized email, hashes password, and logs in', async () => {
    const { app, store } = createTestHarness();

    const signupRes = await request(app).post('/api/auth/signup').send({
      email: '  FAN@Example.COM  ',
      password: 'ExamplePassword123',
      name: '  Cricket Fan  ',
    });

    expect(signupRes.status).toBe(201);
    expect(typeof signupRes.body.token).toBe('string');
    expect(signupRes.body.user).toEqual({
      id: expect.any(String),
      email: 'fan@example.com',
      name: 'Cricket Fan',
      role: 'fan',
    });
    expect(signupRes.body.user).not.toHaveProperty('passwordHash');
    expect(signupRes.body.user).not.toHaveProperty('password_hash');

    const stored = store.getRawByEmail('fan@example.com');
    expect(stored).toBeDefined();
    expect(stored?.passwordHash).not.toBe('ExamplePassword123');
    expect(stored?.passwordHash).toMatch(/^\$2[aby]\$12\$/);

    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'Fan@example.com',
      password: 'ExamplePassword123',
    });

    expect(loginRes.status).toBe(200);
    expect(typeof loginRes.body.token).toBe('string');
    expect(loginRes.body.user).toEqual(signupRes.body.user);
  });

  it('rejects duplicate signup with HTTP 409', async () => {
    const { app } = createTestHarness();

    const first = await request(app).post('/api/auth/signup').send({
      email: 'dup@example.com',
      password: 'ExamplePassword123',
      name: 'First Fan',
    });
    expect(first.status).toBe(201);

    const second = await request(app).post('/api/auth/signup').send({
      email: 'DUP@example.com',
      password: 'ExamplePassword123',
      name: 'Second Fan',
    });
    expect(second.status).toBe(409);
  });

  it('handles concurrent duplicate signups safely via repository conflict', async () => {
    const { app, store } = createTestHarness();
    store.setDelayNextFind(true);

    const [resA, resB] = await Promise.all([
      request(app).post('/api/auth/signup').send({
        email: 'race@example.com',
        password: 'ExamplePassword123',
        name: 'Race One',
      }),
      request(app).post('/api/auth/signup').send({
        email: 'race@example.com',
        password: 'ExamplePassword123',
        name: 'Race Two',
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
  });

  it('never accepts client-supplied admin roles during signup', async () => {
    const { app } = createTestHarness();

    const res = await request(app).post('/api/auth/signup').send({
      email: 'sneaky@example.com',
      password: 'ExamplePassword123',
      name: 'Sneaky User',
      role: 'admin',
    });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('fan');

    const adminAttempt = await request(app)
      .get('/api/test-admin')
      .set('Authorization', `Bearer ${res.body.token}`);

    expect(adminAttempt.status).toBe(403);
  });

  it('rejects invalid email, empty name, short password, and >72-byte password with HTTP 400', async () => {
    const { app } = createTestHarness();

    const badEmail = await request(app).post('/api/auth/signup').send({
      email: 'not-an-email',
      password: 'ExamplePassword123',
      name: 'Fan',
    });
    expect(badEmail.status).toBe(400);

    const emptyName = await request(app).post('/api/auth/signup').send({
      email: 'valid@example.com',
      password: 'ExamplePassword123',
      name: '   ',
    });
    expect(emptyName.status).toBe(400);

    const shortPw = await request(app).post('/api/auth/signup').send({
      email: 'valid@example.com',
      password: 'short',
      name: 'Fan',
    });
    expect(shortPw.status).toBe(400);

    const over72BytesAscii = await request(app).post('/api/auth/signup').send({
      email: 'valid@example.com',
      password: 'a'.repeat(73),
      name: 'Fan',
    });
    expect(over72BytesAscii.status).toBe(400);

    // 19 four-byte emojis = 19 chars, 76 UTF-8 bytes (> 72-byte bcrypt limit)
    const over72BytesUtf8 = await request(app).post('/api/auth/signup').send({
      email: 'valid@example.com',
      password: '🏏'.repeat(19),
      name: 'Fan',
    });
    expect(over72BytesUtf8.status).toBe(400);
  });

  it('returns generic 401 for wrong password and nonexistent email', async () => {
    const { app } = createTestHarness();

    await request(app).post('/api/auth/signup').send({
      email: 'real@example.com',
      password: 'ExamplePassword123',
      name: 'Real Fan',
    });

    const wrongPw = await request(app).post('/api/auth/login').send({
      email: 'real@example.com',
      password: 'WrongPassword123',
    });
    const unknownEmail = await request(app).post('/api/auth/login').send({
      email: 'missing@example.com',
      password: 'ExamplePassword123',
    });

    expect(wrongPw.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPw.body).toEqual(unknownEmail.body);
  });

  it('rejects missing, malformed, invalid, expired, wrong-alg tokens, and deleted users on GET /api/auth/me', async () => {
    const { app, store } = createTestHarness();

    const signupRes = await request(app).post('/api/auth/signup').send({
      email: 'me@example.com',
      password: 'ExamplePassword123',
      name: 'Me Fan',
    });
    const userId = signupRes.body.user.id as string;
    const validToken = signupRes.body.token as string;

    expect((await request(app).get('/api/auth/me')).status).toBe(401);
    expect(
      (await request(app).get('/api/auth/me').set('Authorization', 'Basic abc')).status,
    ).toBe(401);
    expect(
      (await request(app).get('/api/auth/me').set('Authorization', 'Bearer not-a-jwt'))
        .status,
    ).toBe(401);

    const expiredToken = jwt.sign({}, requireJwtSecret(), {
      subject: userId,
      algorithm: 'HS256',
      expiresIn: '-10s',
    });
    expect(
      (
        await request(app)
          .get('/api/auth/me')
          .set('Authorization', `Bearer ${expiredToken}`)
      ).status,
    ).toBe(401);

    const forgedNoneToken = [
      Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
      Buffer.from(JSON.stringify({ sub: userId })).toString('base64url'),
      '',
    ].join('.');
    expect(
      (
        await request(app)
          .get('/api/auth/me')
          .set('Authorization', `Bearer ${forgedNoneToken}`)
      ).status,
    ).toBe(401);

    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${validToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body).toEqual({ user: signupRes.body.user });

    // Deleted user must be rejected even with a previously valid JWT
    store.deleteUser(userId);
    expect(
      (
        await request(app)
          .get('/api/auth/me')
          .set('Authorization', `Bearer ${validToken}`)
      ).status,
    ).toBe(401);
  });

  it('enforces server-side roles from the database for fan vs admin routes', async () => {
    const { app, store } = createTestHarness();

    const signupRes = await request(app).post('/api/auth/signup').send({
      email: 'rolecheck@example.com',
      password: 'ExamplePassword123',
      name: 'Role Check User',
    });
    const userId = signupRes.body.user.id as string;
    const token = signupRes.body.token as string;

    // Fan attempting admin route (even with tampered query/body role) gets 403
    const fanAttempt = await request(app)
      .get('/api/test-admin?role=admin')
      .set('Authorization', `Bearer ${token}`);
    expect(fanAttempt.status).toBe(403);

    // Promote user in authoritative DB store -> same valid JWT now authorizes admin route
    store.setUserRole(userId, 'admin');
    const adminAttempt = await request(app)
      .get('/api/test-admin')
      .set('Authorization', `Bearer ${token}`);
    expect(adminAttempt.status).toBe(200);
    expect(adminAttempt.body.user.role).toBe('admin');
  });

  it('rate-limits signup (10/15m) and login (20/15m) independently and ignores spoofed X-Forwarded-For', async () => {
    const { repo } = createInMemoryUserRepository();
    const app = createApp({ userRepository: repo });

    for (let i = 0; i < 10; i++) {
      const res = await request(app)
        .post('/api/auth/signup')
        .set('X-Forwarded-For', `203.0.113.${i + 1}`)
        .send({ email: 'invalid-email', password: 'short', name: '' });
      expect(res.status).toBe(400);
    }

    const blockedSignup = await request(app)
      .post('/api/auth/signup')
      .set('X-Forwarded-For', '203.0.113.250')
      .send({ email: 'invalid-email', password: 'short', name: '' });
    expect(blockedSignup.status).toBe(429);

    for (let i = 0; i < 20; i++) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', `198.51.100.${i + 1}`)
        .send({ email: 'invalid-email', password: '' });
      expect(res.status).toBe(400);
    }

    const blockedLogin = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '198.51.100.250')
      .send({ email: 'invalid-email', password: '' });
    expect(blockedLogin.status).toBe(429);
  });

  it('provisions admin accounts safely via CLI helper without promoting existing fans', async () => {
    const { repo } = createInMemoryUserRepository();

    const admin = await provisionAdminAccount(
      {
        email: '  Admin@Example.com ',
        name: 'Site Admin',
        password: 'AdminPassword123',
      },
      repo,
    );

    expect(admin).toEqual({
      id: expect.any(String),
      email: 'admin@example.com',
      name: 'Site Admin',
      role: 'admin',
    });

    const fanApp = createApp({ userRepository: repo });
    await request(fanApp).post('/api/auth/signup').send({
      email: 'existingfan@example.com',
      password: 'ExamplePassword123',
      name: 'Existing Fan',
    });

    await expect(
      provisionAdminAccount(
        {
          email: 'existingfan@example.com',
          name: 'Promote Attempt',
          password: 'AdminPassword123',
        },
        repo,
      ),
    ).rejects.toThrow(/refusing to promote/i);
  });
});
