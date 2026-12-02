import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { safeStorage } from 'electron';
import { z } from 'zod';
import { modelId } from '../shared/domain.js';
import { localEndpoint, type Provider, type ProviderConfig } from '../shared/connections.js';

const stored = z.object({ key: z.string().max(1024), model: modelId, additionalModels: z.array(modelId).max(12).optional(), endpoint: z.string().max(500).refine(localEndpoint).optional() });
type Encryption = {
  available(): boolean;
  encrypt(text: string): Buffer;
  decrypt(bytes: Buffer): string;
};
const operatingSystemEncryption: Encryption = {
  available: () => safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())),
  encrypt: text => safeStorage.encryptString(text),
  decrypt: bytes => safeStorage.decryptString(bytes),
};

export class Credentials {
  private memory = new Map<Provider, ProviderConfig>();

  constructor(private root: string, private vault: Encryption = operatingSystemEncryption) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
  }

  get(provider: Provider): ProviderConfig | undefined {
    if (this.memory.has(provider)) return this.memory.get(provider);
    if (!this.vault.available()) return;
    try {
      return stored.parse(JSON.parse(this.vault.decrypt(readFileSync(this.file(provider)))));
    } catch {
      return undefined;
    }
  }

  save(provider: Provider, config: ProviderConfig): boolean {
    if (!this.vault.available()) {
      this.memory.set(provider, config);
      return false;
    }
    const destination = this.file(provider);
    const temp = destination + '.' + randomUUID();
    try {
      writeFileSync(temp, this.vault.encrypt(JSON.stringify(config)), { flag: 'wx', mode: 0o600 });
      renameSync(temp, destination);
      this.memory.delete(provider);
    } finally { rmSync(temp, { force: true }); }
    return true;
  }

  forget(provider: Provider) {
    rmSync(this.file(provider), { force: true });
    this.memory.delete(provider);
  }

  private file(provider: Provider) { return join(this.root, provider + '.encrypted'); }
}
