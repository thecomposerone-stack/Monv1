import fs from 'fs';
import path from 'path';
import type { EngineConfig } from '../../core/configuration/config.ts';
import { atomicWriteFileSync, ensureDirSync, sha256 } from '../../core/utilities/math.ts';

export interface ModelManifestEntry {
  symbol: string;
  marketType: string;
  championVersion: string;
  challengerVersion: string;
  previousVersions: string[];
  checksums: {
    champion: Record<string, string>;
    challenger: Record<string, string>;
  };
}

export interface ModelManifest {
  updatedAtUtc: number;
  entries: Record<string, ModelManifestEntry>;
}

export class FileStorageManager {
  private readonly config: EngineConfig;

  constructor(config: EngineConfig) {
    this.config = config;
    this.ensureStructure();
  }

  public ensureStructure(): void {
    const dirs = [
      path.join(this.config.paths.modelsDir, 'champion'),
      path.join(this.config.paths.modelsDir, 'challenger'),
      path.join(this.config.paths.modelsDir, 'previous_versions'),
      path.join(this.config.paths.datasetsDir, 'raw'),
      path.join(this.config.paths.datasetsDir, 'processed'),
      path.join(this.config.paths.datasetsDir, 'backups'),
      path.join(this.config.paths.exportsDir, 'predictions'),
      path.join(this.config.paths.exportsDir, 'performance'),
      path.join(this.config.paths.exportsDir, 'datasets'),
      this.config.paths.checkpointsDir,
    ];
    for (const dir of dirs) {
      ensureDirSync(dir);
    }

    const manifestPath = path.join(this.config.paths.modelsDir, 'model_manifest.json');
    if (!fs.existsSync(manifestPath)) {
      const initialManifest: ModelManifest = { updatedAtUtc: Date.now(), entries: {} };
      atomicWriteFileSync(manifestPath, JSON.stringify(initialManifest, null, 2));
    }
  }

  public saveModelBinary(
    role: 'champion' | 'challenger' | 'previous_versions',
    fileName: string,
    payload: unknown
  ): { filePath: string; checksum: string } {
    const safeName = path.basename(fileName);
    const targetPath = path.join(this.config.paths.modelsDir, role, safeName);
    const serialized = JSON.stringify(payload);
    const checksum = atomicWriteFileSync(targetPath, serialized);
    return { filePath: targetPath, checksum };
  }

  public loadModelBinary<T>(filePath: string, expectedChecksum?: string): T | null {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    if (expectedChecksum && sha256(raw) !== expectedChecksum) {
      throw new Error(`Checksum mismatch loading model artifact ${filePath}`);
    }
    return JSON.parse(raw) as T;
  }

  public readManifest(): ModelManifest {
    const manifestPath = path.join(this.config.paths.modelsDir, 'model_manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return { updatedAtUtc: Date.now(), entries: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Partial<ModelManifest>;
      const normalizedEntries: Record<string, ModelManifestEntry> = {};
      const rawEntries = parsed.entries ?? {};
      for (const [key, rawEntry] of Object.entries(rawEntries)) {
        const e = rawEntry as Partial<ModelManifestEntry> & {
          checksums?:
            | { champion?: Record<string, string>; challenger?: Record<string, string> }
            | Record<string, string>;
        };
        const rawChecksums = e.checksums as
          | { champion?: Record<string, string>; challenger?: Record<string, string> }
          | undefined;
        const hasSplitMaps =
          rawChecksums !== undefined &&
          typeof rawChecksums.champion === 'object' &&
          rawChecksums.champion !== null &&
          typeof rawChecksums.challenger === 'object' &&
          rawChecksums.challenger !== null;

        normalizedEntries[key] = {
          symbol: String(e.symbol ?? key.split(':')[0] ?? ''),
          marketType: String(e.marketType ?? key.split(':')[1] ?? 'SPOT'),
          championVersion: String(e.championVersion ?? ''),
          challengerVersion: String(e.challengerVersion ?? ''),
          previousVersions: Array.isArray(e.previousVersions) ? e.previousVersions.map(String) : [],
          checksums: hasSplitMaps
            ? {
                champion: { ...(rawChecksums!.champion ?? {}) },
                challenger: { ...(rawChecksums!.challenger ?? {}) },
              }
            : { champion: {}, challenger: {} },
        };
      }
      return {
        updatedAtUtc: typeof parsed.updatedAtUtc === 'number' ? parsed.updatedAtUtc : Date.now(),
        entries: normalizedEntries,
      };
    } catch {
      return { updatedAtUtc: Date.now(), entries: {} };
    }
  }

  public writeManifest(manifest: ModelManifest): string {
    manifest.updatedAtUtc = Date.now();
    const manifestPath = path.join(this.config.paths.modelsDir, 'model_manifest.json');
    return atomicWriteFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  }

  public saveCheckpoint(
    name: 'synchronization.json' | 'learning_state.json' | 'recovery_state.json',
    data: unknown
  ): string {
    const safeName = path.basename(name);
    const targetPath = path.join(this.config.paths.checkpointsDir, safeName);
    return atomicWriteFileSync(targetPath, JSON.stringify(data, null, 2));
  }

  public readCheckpoint<T>(
    name: 'synchronization.json' | 'learning_state.json' | 'recovery_state.json'
  ): T | null {
    const safeName = path.basename(name);
    const targetPath = path.join(this.config.paths.checkpointsDir, safeName);
    if (!fs.existsSync(targetPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(targetPath, 'utf-8')) as T;
    } catch {
      return null;
    }
  }

  public writeExport(
    category: 'predictions' | 'performance' | 'datasets',
    fileName: string,
    content: string
  ): string {
    const safeName = path.basename(fileName);
    const targetPath = path.join(this.config.paths.exportsDir, category, safeName);
    atomicWriteFileSync(targetPath, content);
    return targetPath;
  }
}
