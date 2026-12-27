import { InputError } from "./errors";

function invalid(): never {
  throw new InputError("NO_VALID_REFERENCE", "Cannot safely read the reference image metadata.");
}

// Discard EXIF, XMP and text records without decoding, recompressing or modifying the avatar.
function jpeg(data: Buffer): Buffer {
  const keep = [data.subarray(0, 2)];
  let pos = 2;
  while (pos + 1 < data.length) {
    const start = pos;
    if (data[pos] !== 0xff) invalid();
    while (data[pos] === 0xff) pos++;
    const marker = data[pos++];
    if (marker === 0xda || marker === 0xd9) {
      keep.push(data.subarray(start));
      return Buffer.concat(keep);
    }
    if (pos + 2 > data.length) invalid();
    const length = data.readUInt16BE(pos);
    if (length < 2 || pos + length > data.length) invalid();
    pos += length;
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) keep.push(data.subarray(start, pos));
  }
  return invalid();
}

function png(data: Buffer): Buffer {
  const keep = [data.subarray(0, 8)];
  for (let pos = 8; pos + 12 <= data.length;) {
    const end = pos + 12 + data.readUInt32BE(pos);
    if (end > data.length) invalid();
    const tag = data.toString("ascii", pos + 4, pos + 8);
    if (!["eXIf", "tEXt", "zTXt", "iTXt"].includes(tag)) keep.push(data.subarray(pos, end));
    if (tag === "IEND") return Buffer.concat(keep);
    pos = end;
  }
  return invalid();
}

function webp(data: Buffer): Buffer {
  const keep = [data.subarray(0, 12)];
  for (let pos = 12; pos < data.length;) {
    if (pos + 8 > data.length) invalid();
    const length = data.readUInt32LE(pos + 4);
    const end = pos + 8 + length + (length % 2);
    if (end > data.length) invalid();
    const tag = data.toString("ascii", pos, pos + 4);
    if (tag !== "EXIF" && tag !== "XMP ") keep.push(data.subarray(pos, end));
    pos = end;
  }
  const result = Buffer.concat(keep);
  result.writeUInt32LE(result.length - 8, 4);
  if (result.toString("ascii", 12, 16) === "VP8X" && result.length > 20) result[20] = result[20]! & ~0x0c;
  return result;
}

export function withoutLocationMetadata(data: Buffer, mimeType: string) {
  if (mimeType === "image/png") return png(data);
  if (mimeType === "image/jpeg") return jpeg(data);
  if (mimeType === "image/webp") return webp(data);
  return invalid();
}
