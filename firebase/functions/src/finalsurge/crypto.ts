/**
 * Encrypts integration credentials (the Final Surge login, Strava tokens) with Cloud KMS (REST, no extra dependency).
 *
 * The key lives in europe-west1. Only the dedicated sync account (FINAL_SURGE_SA) may decrypt; the shared runtime
 * account may only encrypt (scripts/tasks/provision.sh). Every ciphertext is bound to its user id (additional
 * authenticated data), so a copied ciphertext cannot be decrypted for another account.
 */

export interface Crypter {
  encrypt(uid: string, plaintext: string): Promise<string>;
  decrypt(uid: string, ciphertext: string): Promise<string>;
}

export class CryptoError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

export class KmsCrypter implements Crypter {
  /** `purpose` binds ciphertexts to one integration too: a Final Surge ciphertext cannot be decrypted as Strava tokens. */
  constructor(private readonly keyName: string, private readonly token: () => Promise<string>, private readonly fetchImpl: typeof fetch = fetch,
    private readonly purpose = 'krok-finalsurge') {
    if (!/^projects\/[^/]+\/locations\/[^/]+\/keyRings\/[^/]+\/cryptoKeys\/[^/]+$/.test(keyName)) throw new CryptoError(0, 'Encryption key is not configured.');
  }

  private async call(op: 'encrypt' | 'decrypt', body: object): Promise<Record<string, unknown>> {
    const res = await this.fetchImpl(`https://cloudkms.googleapis.com/v1/${this.keyName}:${op}`, {
      method: 'POST', headers: { Authorization: `Bearer ${await this.token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    // Never include the response body in the error: a decrypt answer contains the password.
    if (!res.ok) throw new CryptoError(res.status, `Cloud KMS ${op} failed with ${res.status}.`);
    return await res.json() as Record<string, unknown>;
  }

  async encrypt(uid: string, plaintext: string): Promise<string> {
    const out = await this.call('encrypt', { plaintext: b64(plaintext), additionalAuthenticatedData: b64(`${this.purpose}:${uid}`) });
    if (typeof out.ciphertext !== 'string') throw new CryptoError(502, 'Cloud KMS returned no ciphertext.');
    return out.ciphertext;
  }

  async decrypt(uid: string, ciphertext: string): Promise<string> {
    const out = await this.call('decrypt', { ciphertext, additionalAuthenticatedData: b64(`${this.purpose}:${uid}`) });
    if (typeof out.plaintext !== 'string') throw new CryptoError(502, 'Cloud KMS returned no plaintext.');
    return Buffer.from(out.plaintext, 'base64').toString('utf8');
  }
}
