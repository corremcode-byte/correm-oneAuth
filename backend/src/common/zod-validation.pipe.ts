import { HttpStatus, Injectable, type PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { ApiError, ErrorCode } from './errors.js';

export interface ValidationIssue {
  field: string;
  message: string;
}

/**
 * Validates a request part against a zod schema. Object schemas should be
 * `.strict()` so unknown fields are rejected. Error details name the fields and
 * reasons, never echo the submitted values (they may be passwords).
 */
@Injectable()
export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.output<T> {
    const result = this.schema.safeParse(value ?? {});
    if (result.success) return result.data;

    const details: ValidationIssue[] = result.error.issues.map((issue) => ({
      field:
        issue.path.length > 0 ? issue.path.map(String).join('.') : '(body)',
      message:
        issue.code === 'unrecognized_keys'
          ? `unknown field(s): ${issue.keys.join(', ')}`
          : issue.message,
    }));
    throw new ApiError(
      HttpStatus.BAD_REQUEST,
      ErrorCode.VALIDATION_FAILED,
      'The request is invalid.',
      details,
    );
  }
}
