import {
  createPrivateKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from 'node:crypto';
import type { KeyHardwareLevel } from '../../src/api/endpoints';
import type { DeviceKeyProvider } from '../../src/features/auth/deviceRegistration';
import { DeviceKeyError } from '../../src/security/deviceKeyErrors';

/**
 * Software P-256 implementation of DeviceKeyProvider for tests and the
 * smoke script (NOT for the app: the app uses the hardware module). Signs
 * exactly like the native code: ECDSA P-256 / SHA-256, DER, base64.
 */
export class SoftwareDeviceKey implements DeviceKeyProvider {
  private privateKey: KeyObject | null = null;
  publicKeySpki: string | null = null;
  readonly prompts: string[] = [];
  /** Make the next sign() fail like the native module would. */
  nextSignError: DeviceKeyError | null = null;
  signCount = 0;

  constructor(private readonly level: KeyHardwareLevel = 'software') {}

  async generateKey() {
    const { privateKey, publicKey } = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
    });
    this.privateKey = privateKey;
    this.publicKeySpki = publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64');
    return { publicKey: this.publicKeySpki, hardwareLevel: this.level };
  }

  async getPublicKey() {
    return this.publicKeySpki;
  }

  async sign(base64Message: string, promptText: string): Promise<string> {
    this.prompts.push(promptText);
    if (this.nextSignError) {
      const error = this.nextSignError;
      this.nextSignError = null;
      throw error;
    }
    if (!this.privateKey) {
      throw new DeviceKeyError('not_found', 'no key');
    }
    this.signCount += 1;
    return sign('sha256', Buffer.from(base64Message, 'base64'), {
      key: this.privateKey,
      dsaEncoding: 'der',
    }).toString('base64');
  }

  async deleteKey() {
    this.privateKey = null;
    this.publicKeySpki = null;
  }

  async getHardwareLevel() {
    return this.privateKey ? this.level : null;
  }

  /** PEM export so the smoke script can keep the key between steps. */
  exportPkcs8(): string | null {
    return this.privateKey
      ? (this.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string)
      : null;
  }

  importPkcs8(pem: string, spki: string): void {
    this.privateKey = createPrivateKey(pem);
    this.publicKeySpki = spki;
  }
}
