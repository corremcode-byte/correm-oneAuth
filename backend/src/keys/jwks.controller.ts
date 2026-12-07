import { Controller, Get, Header } from '@nestjs/common';
import { KeysService, type PublicJwk } from './keys.service.js';

/** Public signing keys (doc 3.13 / 7.4) - lets verifiers check access tokens offline. */
@Controller('.well-known')
export class JwksController {
  constructor(private readonly keys: KeysService) {}

  @Get('jwks.json')
  @Header('Cache-Control', 'public, max-age=300')
  async jwks(): Promise<{ keys: PublicJwk[] }> {
    return this.keys.getJwks();
  }
}
