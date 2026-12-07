import { RequestMethod } from '@nestjs/common';
import { JwksController } from './jwks.controller.js';
import type { KeysService, PublicJwk } from './keys.service.js';

const JWK: PublicJwk = {
  kty: 'EC',
  crv: 'P-256',
  x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
  y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
  kid: '019aa000-0000-7000-8000-000000000001',
  alg: 'ES256',
  use: 'sig',
};

describe('JwksController', () => {
  it('returns the key set from KeysService unchanged', async () => {
    const keys = { getJwks: vi.fn().mockResolvedValue({ keys: [JWK] }) };
    const controller = new JwksController(keys as unknown as KeysService);
    await expect(controller.jwks()).resolves.toEqual({ keys: [JWK] });
    expect(keys.getJwks).toHaveBeenCalledTimes(1);
  });

  it('returns an empty key set (empty state) without failing', async () => {
    const keys = { getJwks: vi.fn().mockResolvedValue({ keys: [] }) };
    const controller = new JwksController(keys as unknown as KeysService);
    await expect(controller.jwks()).resolves.toEqual({ keys: [] });
  });

  it('propagates a KeysService failure (e.g. DB down) to the exception filter', async () => {
    const keys = { getJwks: vi.fn().mockRejectedValue(new Error('db down')) };
    const controller = new JwksController(keys as unknown as KeysService);
    await expect(controller.jwks()).rejects.toThrow('db down');
  });

  it('is served at GET /.well-known/jwks.json with a 5-minute public cache header', () => {
    expect(Reflect.getMetadata('path', JwksController)).toBe('.well-known');
    const handler = Object.getOwnPropertyDescriptor(
      JwksController.prototype,
      'jwks',
    )?.value as object;
    expect(Reflect.getMetadata('path', handler)).toBe('jwks.json');
    expect(Reflect.getMetadata('method', handler)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata('__headers__', handler)).toEqual([
      { name: 'Cache-Control', value: 'public, max-age=300' },
    ]);
  });
});
