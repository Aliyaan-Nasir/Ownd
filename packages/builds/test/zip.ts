/**
 * Minimal zip writer for tests. Unlike real zip tools it will happily write the hostile archives
 * the build processor must reject: bad names, symlinks, encrypted flags, lying sizes, bombs.
 */
import { crc32, deflateRawSync } from "node:zlib";

export interface ZipItem {
  name: string;
  data?: Buffer | string;
  /** 0 stores, 8 deflates (default), anything else is written as stored bytes with that method id. */
  method?: number;
  /** Unix mode, e.g. 0o100644 (default for files), 0o040755 (default for names ending in "/"), 0o120777. */
  mode?: number;
  encrypted?: boolean;
  /** Overrides the declared uncompressed size. */
  declaredSize?: number;
}

export function makeZip(items: ZipItem[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const item of items) {
    const name = Buffer.from(item.name, "utf8");
    const raw = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data ?? "", "utf8");
    const isDir = item.name.endsWith("/");
    const method = item.method ?? (isDir ? 0 : 8);
    let body = method === 8 ? deflateRawSync(raw) : raw;
    let flags = 0x0800; // UTF-8 names
    if (item.encrypted) {
      flags |= 0x0001;
      body = Buffer.concat([Buffer.alloc(12, 7), body]); // traditional encryption header
    }
    const crc = crc32(raw);
    const size = item.declaredSize ?? raw.length;
    const mode = item.mode ?? (isDir ? 0o040755 : 0o100644);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12); // 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 30, 4); // made by Unix
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(((mode << 16) | (isDir ? 0x10 : 0)) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

export const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Snake</title>
  <script src="js/game.js"></script>
</head>
<body><canvas id="c"></canvas></body>
</html>
`;
