import { z } from 'zod';

export const BCRYPT_MAX_PASSWORD_BYTES = 72;

const normalizedEmailSchema = z
  .string({ error: 'Email is required' })
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Invalid email address' }))
  .pipe(z.string().max(254, 'Email must be at most 254 characters'));

const nameSchema = z
  .string({ error: 'Name is required' })
  .trim()
  .min(1, 'Name is required')
  .max(100, 'Name must be at most 100 characters');

const signupPasswordSchema = z
  .string({ error: 'Password is required' })
  .min(8, 'Password must be at least 8 characters')
  .refine(
    (value) => Buffer.byteLength(value, 'utf8') <= BCRYPT_MAX_PASSWORD_BYTES,
    `Password must not exceed ${BCRYPT_MAX_PASSWORD_BYTES} bytes`,
  );

const loginPasswordSchema = z
  .string({ error: 'Password is required' })
  .min(1, 'Password is required')
  .refine(
    (value) => Buffer.byteLength(value, 'utf8') <= BCRYPT_MAX_PASSWORD_BYTES,
    `Password must not exceed ${BCRYPT_MAX_PASSWORD_BYTES} bytes`,
  );

export const signupSchema = z.object({
  email: normalizedEmailSchema,
  password: signupPasswordSchema,
  name: nameSchema,
});

export const loginSchema = z.object({
  email: normalizedEmailSchema,
  password: loginPasswordSchema,
});

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
