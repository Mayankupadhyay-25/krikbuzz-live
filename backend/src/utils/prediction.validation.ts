import { z } from 'zod';

export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'] as const;
export type PredictionBucket = (typeof PREDICTION_BUCKETS)[number];

export const createPredictionSchema = z.object({
  innings: z
    .number({ error: 'Innings must be a number' })
    .int('Innings must be an integer')
    .refine((val) => val === 1 || val === 2, 'Innings must be 1 or 2'),
  over: z
    .number({ error: 'Over must be a number' })
    .int('Over must be an integer')
    .min(1, 'Over must be at least 1'),
  bucket: z.enum(PREDICTION_BUCKETS, {
    error: 'Bucket must be one of 0-5, 6-10, 11+',
  }),
});

export type CreatePredictionInput = z.infer<typeof createPredictionSchema>;
