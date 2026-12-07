import fs from 'fs';
import path from 'path';
import zlib from 'node:zlib';

const EXCLUDED_DIRS = new Set(['node_modules', 'dist', 'files', '.git', '.aistudio']);

function collectFiles(rootDir: string, currentDir: string, out: Array<{ relPath: string; absPath: string }>): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (EXCLUDED_DIRS.has(entry.name)) continue;
    const absPath = path.resolve(currentDir, entry.name);
    if (!absPath.startsWith(rootDir + path.sep)) continue;
    if (entry.isDirectory()) {
      collectFiles(rootDir, absPath, out);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.tmp') || entry.name.includes('.corrupt.') || entry.name.startsWith('.env')) {
        if (entry.name !== '.env.example') continue;
      }
      const relPath = path.relative(rootDir, absPath).split(path.sep).join('/');
      out.push({ relPath, absPath });
    }
  }
}

function toDosTimeDate(mtime: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, mtime.getUTCFullYear());
  const dosDate =
    ((year - 1980) << 9) | ((mtime.getUTCMonth() + 1) << 5) | mtime.getUTCDate();
  const dosTime =
    (mtime.getUTCHours() << 11) |
    (mtime.getUTCMinutes() << 5) |
    Math.floor(mtime.getUTCSeconds() / 2);
  return { dosTime, dosDate };
}

export function buildProjectZipBuffer(projectRoot: string): {
  buffer: Buffer;
  fileCount: number;
} {
  const resolvedRoot = path.resolve(projectRoot);
  const files: Array<{ relPath: string; absPath: string }> = [];
  collectFiles(resolvedRoot, resolvedRoot, files);
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const item of files) {
    const raw = fs.readFileSync(item.absPath);
    const stat = fs.statSync(item.absPath);
    const compressed = zlib.deflateRawSync(raw);
    const crc = zlib.crc32(raw) >>> 0;
    const nameBuf = Buffer.from(item.relPath, 'utf8');
    const { dosTime, dosDate } = toDosTimeDate(stat.mtime);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localChunks.push(lfh, nameBuf, compressed);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralChunks.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const centralDirSize = centralChunks.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return {
    buffer: Buffer.concat([...localChunks, ...centralChunks, eocd]),
    fileCount: files.length,
  };
}
