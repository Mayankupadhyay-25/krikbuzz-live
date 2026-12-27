import path from 'node:path';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { closePool, sanitizeDatabaseErrorMessage } from '../config/database.js';
import {
  postgresUserRepository,
  type UserRepository,
} from '../repositories/user.repository.js';
import { authService, serializeUser } from '../services/auth.service.js';
import type { SafeUser } from '../types/auth.types.js';
import { signupSchema } from '../utils/auth.validation.js';
import { AppError } from '../utils/errors.js';

export interface AdminProvisionInput {
  email: string;
  name: string;
  password: string;
}

/**
 * Validate and provision a new admin account without ever promoting an existing user.
 */
export async function provisionAdminAccount(
  input: AdminProvisionInput,
  userRepository: UserRepository = postgresUserRepository,
  hashPasswordFn: (password: string) => Promise<string> = authService.hashPassword,
): Promise<SafeUser> {
  const parsed = signupSchema.safeParse(input);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? 'Invalid admin account input';
    throw AppError.badRequest(message);
  }

  const existing = await userRepository.findByEmail(parsed.data.email);
  if (existing) {
    throw AppError.conflict(
      'An account with this email already exists; refusing to promote or overwrite an existing user',
    );
  }

  const passwordHash = await hashPasswordFn(parsed.data.password);
  const created = await userRepository.createAdminUser({
    email: parsed.data.email,
    name: parsed.data.name,
    passwordHash,
  });

  return serializeUser(created);
}

function promptLine(question: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function promptMaskedPassword(question: string): Promise<string> {
  return new Promise((resolve) => {
    let muted = false;
    const mutableStdout = new Writable({
      write(chunk, encoding, callback) {
        if (!muted) {
          process.stdout.write(chunk, encoding);
        }
        callback();
      },
    });

    const rl = readline.createInterface({
      input: process.stdin,
      output: mutableStdout,
      terminal: true,
    });

    rl.question(question, (answer) => {
      muted = false;
      process.stdout.write('\n');
      rl.close();
      resolve(answer);
    });
    muted = true;
  });
}

async function resolveInputFromEnvOrPrompt(): Promise<AdminProvisionInput> {
  const envEmail = process.env.ADMIN_EMAIL?.trim();
  const envName = process.env.ADMIN_NAME?.trim();
  const envPassword = process.env.ADMIN_PASSWORD;

  if (envEmail && envName && envPassword) {
    return {
      email: envEmail,
      name: envName,
      password: envPassword,
    };
  }

  if (!process.stdin.isTTY) {
    throw new Error(
      'Provide ADMIN_EMAIL, ADMIN_NAME, and ADMIN_PASSWORD environment variables in non-interactive mode',
    );
  }

  const email = envEmail || (await promptLine('Admin email: '));
  const name = envName || (await promptLine('Admin name: '));
  const password = envPassword || (await promptMaskedPassword('Admin password: '));

  return { email, name, password };
}

async function main(): Promise<void> {
  try {
    const input = await resolveInputFromEnvOrPrompt();
    const admin = await provisionAdminAccount(input);
    console.log(
      `Admin account provisioned: ${admin.email} (id: ${admin.id}, role: ${admin.role})`,
    );
  } catch (error) {
    const raw = error instanceof Error ? error.message : 'Admin provisioning failed';
    console.error(`Admin provisioning error: ${sanitizeDatabaseErrorMessage(raw)}`);
    process.exitCode = 1;
  } finally {
    await closePool().catch(() => undefined);
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  await main();
}
