/** ZIP32, stored (no compression), UTF-8 names, two deterministic entries.
 * No graph titles, timestamps, comments, extra fields or caller-supplied paths. */
export const battleFile = "axiom-battle-card.pdf";
export const simulatorFile = (routed: boolean) => routed ? "axiom-sim-routed.html" : "axiom-sim-serial.html";

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let v = index;
  for (let i = 0; i < 8; i++) v = (v >>> 1) ^ ((v & 1) ? 0xedb88320 : 0);
  return v;
});

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const octet of bytes) crc = crcTable[(crc ^ octet) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function walkBundle(pdf: Uint8Array, html: Uint8Array, routed: boolean) {
  const encoder = new TextEncoder();
  const files = [
    { name: encoder.encode(battleFile), data: pdf },
    { name: encoder.encode(simulatorFile(routed)), data: html },
  ];
  const offset = files.reduce((size, file) => size + 30 + file.name.length + file.data.length, 0);
  const directory = files.reduce((size, file) => size + 46 + file.name.length, 0);
  if (!pdf.length || !html.length || offset + directory + 22 >= 0xffffffff) throw new Error("Cannot pack this pair.");
  const bytes = new Uint8Array(offset + directory + 22);
  const view = new DataView(bytes.buffer);
  const u16 = (at: number, value: number) => view.setUint16(at, value, true);
  const u32 = (at: number, value: number) => view.setUint32(at, value, true);
  let local = 0;
  let record = offset;
  for (const { name, data } of files) {
    u32(local, 0x04034b50);
    u16(local + 4, 20);
    u16(local + 6, 0x0800);
    u16(local + 12, 33); // ZIP epoch, 1980-01-01
    u32(local + 14, crc32(data));
    u32(local + 18, data.length);
    u32(local + 22, data.length);
    u16(local + 26, name.length);
    bytes.set(name, local + 30);
    bytes.set(data, local + 30 + name.length);
    u32(record, 0x02014b50);
    u16(record + 4, 20);
    bytes.set(bytes.subarray(local + 4, local + 30), record + 6);
    u32(record + 42, local);
    bytes.set(name, record + 46);
    local += 30 + name.length + data.length;
    record += 46 + name.length;
  }
  u32(record, 0x06054b50);
  u16(record + 8, files.length);
  u16(record + 10, files.length);
  u32(record + 12, directory);
  u32(record + 16, offset);
  return bytes;
}
