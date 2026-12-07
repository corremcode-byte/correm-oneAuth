import { z } from 'zod';
import { ApiError, ErrorCode } from './errors.js';
import { ZodValidationPipe } from './zod-validation.pipe.js';

const schema = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email()),
    password: z.string().min(12),
    profile: z
      .object({ name: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();

function capture(fn: () => unknown): ApiError {
  try {
    fn();
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('expected an error');
}

describe('ZodValidationPipe', () => {
  const pipe = new ZodValidationPipe(schema);

  it('returns the transformed output for a valid value', () => {
    expect(
      pipe.transform({
        email: '  Alice@Example.COM ',
        password: 'correct horse battery',
      }),
    ).toEqual({
      email: 'alice@example.com',
      password: 'correct horse battery',
    });
  });

  it('treats undefined / null as an empty object', () => {
    const optional = new ZodValidationPipe(
      z.object({ q: z.string().optional() }).strict(),
    );
    expect(optional.transform(undefined)).toEqual({});
    expect(optional.transform(null)).toEqual({});
  });

  it('rejects unknown keys with VALIDATION_FAILED and an "unknown field(s)" detail', () => {
    const error = capture(() =>
      pipe.transform({
        email: 'a@b.co',
        password: 'long enough password',
        isAdmin: true,
        role: 'superadmin',
      }),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error.getStatus()).toBe(400);
    expect(error.code).toBe(ErrorCode.VALIDATION_FAILED);
    expect(error.message).toBe('The request is invalid.');
    expect(error.details).toEqual([
      { field: '(body)', message: 'unknown field(s): isAdmin, role' },
    ]);
  });

  it('names nested fields with dotted paths', () => {
    const error = capture(() =>
      pipe.transform({
        email: 'a@b.co',
        password: 'long enough password',
        profile: { name: '' },
      }),
    );
    expect(error.details).toEqual([
      { field: 'profile.name', message: expect.any(String) as unknown },
    ]);
  });

  it('details have only field + message and never include the submitted value', () => {
    const secret = 'hunter2-Sup3r';
    const error = capture(() =>
      pipe.transform({ email: 'not-an-email', password: secret.slice(0, 8) }),
    );
    const details = error.details as Array<Record<string, unknown>>;
    expect(details.length).toBeGreaterThanOrEqual(2);
    for (const detail of details) {
      expect(Object.keys(detail).sort()).toEqual(['field', 'message']);
    }
    expect(details.map((d) => d.field).sort()).toEqual(['email', 'password']);
    const serialized = JSON.stringify({
      details: error.details,
      response: error.getResponse(),
      message: error.message,
    });
    expect(serialized).not.toContain(secret.slice(0, 8));
    expect(serialized).not.toContain('not-an-email');
  });

  it('reports a non-object body at (body) without echoing it', () => {
    const error = capture(() => pipe.transform('a string body'));
    expect(error.details).toEqual([
      { field: '(body)', message: expect.any(String) as unknown },
    ]);
    expect(JSON.stringify(error.details)).not.toContain('a string body');
  });
});
