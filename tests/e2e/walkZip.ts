import { expect } from "@playwright/test";
import { crc32 } from "node:zlib";

// Read the central directory independently. Check every local header, payload
// length and checksum, not just an extension or a pair of embedded signatures.
export function entries(buf: Buffer) {
  const end = buf.length - 22;
  expect(buf.readUInt32LE(end)).toBe(0x06054b50);
  expect(buf.readUInt16LE(end + 10)).toBe(2);
  const files = new Map<string, Buffer>();
  let pos = buf.readUInt32LE(end + 16);
  expect(pos + buf.readUInt32LE(end + 12)).toBe(end);
  for (let i = 0; i < 2; i++) {
    expect(buf.readUInt32LE(pos)).toBe(0x02014b50);
    expect(buf.readUInt16LE(pos + 10)).toBe(0);
    const size = buf.readUInt32LE(pos + 20);
    expect(buf.readUInt32LE(pos + 24)).toBe(size);
    const nameSize = buf.readUInt16LE(pos + 28);
    const name = buf.subarray(pos + 46, pos + 46 + nameSize).toString("utf8");
    const local = buf.readUInt32LE(pos + 42);
    expect(buf.readUInt32LE(local)).toBe(0x04034b50);
    expect(buf.readUInt32LE(local + 18)).toBe(size);
    expect(buf.readUInt16LE(local + 26)).toBe(nameSize);
    expect(buf.subarray(local + 30, local + 30 + nameSize).toString("utf8")).toBe(name);
    const start = local + 30 + nameSize + buf.readUInt16LE(local + 28);
    const content = buf.subarray(start, start + size);
    expect(content.length).toBe(size);
    expect(crc32(content)).toBe(buf.readUInt32LE(pos + 16));
    expect(crc32(content)).toBe(buf.readUInt32LE(local + 14));
    files.set(name, content);
    pos += 46 + nameSize + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
  }
  expect(pos).toBe(end);
  return files;
}
