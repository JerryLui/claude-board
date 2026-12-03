// Images the reviewer pastes into an answer or a comment (PROTOCOL.md "Submit"): the
// wire form a submit carries them in, the check that each is a real image of an allowed
// type, and the name each is stored under beside its board (src/store.mjs
// `writeBoardImages`). No filesystem here: a submit is refused whole before anything is
// written.

import { createHash } from 'node:crypto';
import { MAX_IMAGE_BYTES, MAX_SEND_IMAGE_BYTES, megabytes } from './post-limit.mjs';

/** The allowed types, each with its stored extension and the leading bytes a real file of
 * that type starts with. The data URL's own type is a claim; these bytes are the check. */
const TYPES = {
  png: { ext: 'png', magic: b => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  jpeg: { ext: 'jpg', magic: b => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  gif: { ext: 'gif', magic: b => b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1')) },
  webp: { ext: 'webp', magic: b => b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
};

const CONTENT_TYPE = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

/** A stored image's name: the first 16 hex of its bytes' sha256, then its extension. The
 * one shape `GET /b/<boardId>/<name>` serves and a stored answer or comment may name. */
export const IMAGE_NAME = /^[0-9a-f]{16}\.(png|jpg|gif|webp)$/;

export function imageContentType(name) {
  return CONTENT_TYPE[name.slice(name.lastIndexOf('.') + 1)];
}

const refuse = message => Object.assign(new Error(message), { status: 400 });

/** The decoded size of a base64 payload, read off its length so an oversized image is
 * refused before it is decoded. */
function decodedBytes(b64) {
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor(b64.length * 3 / 4) - pad;
}

/** `url` as an image of one of `types`: `{ type, bytes }`, or `{ fault }`: 'type' when it is no
 * base64 data URL of those types, 'size' (with `size`) when it decodes to over `maxBytes`,
 * 'magic' (with `type`) when its bytes are not the type it names. */
function parseImageDataUrl(url, { types, maxBytes }) {
  const m = typeof url === 'string' ? /^data:image\/([a-z]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(url) : null;
  if (!m || !types.includes(m[1])) return { fault: 'type' };
  const size = decodedBytes(m[2]);
  if (size > maxBytes) return { fault: 'size', size };
  const bytes = Buffer.from(m[2], 'base64');
  if (!TYPES[m[1]].magic(bytes)) return { fault: 'magic', type: m[1] };
  return { type: m[1], bytes };
}

const SUBMIT_TYPES = ['png', 'jpeg', 'gif', 'webp'];

const imageName = ({ type, bytes }) => `${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.${TYPES[type].ext}`;

/** A submit's `answers` and `comments` with every `images` entry turned from a data URL
 * into its stored name, plus `files` (name -> bytes) to write. Throws a 400 naming the
 * fault for anything that is not an array of data URLs of an allowed type whose bytes are
 * that type, for an image over MAX_IMAGE_BYTES, and for a submit whose images together
 * pass MAX_SEND_IMAGE_BYTES. An entry with no `images`, or an empty array, is passed on
 * without the key, so a text-only submit is exactly what it was. */
export function decodeSubmitImages({ answers, comments }) {
  const files = new Map();
  let total = 0;
  const convert = (entry, label) => {
    if (!entry || typeof entry !== 'object' || !('images' in entry)) return entry;
    const { images, ...rest } = entry;
    if (images == null) return rest;
    if (!Array.isArray(images)) throw refuse(`${label} "images" must be an array of image data URLs`);
    if (!images.length) return rest;
    const names = images.map((url, i) => {
      const image = parseImageDataUrl(url, { types: SUBMIT_TYPES, maxBytes: MAX_IMAGE_BYTES });
      if (image.fault === 'type') throw refuse(`${label} image ${i + 1} is not a PNG, JPEG, GIF or WebP data URL`);
      if (image.fault === 'size') throw refuse(`${label} image ${i + 1} is ${megabytes(image.size)}, over the ${megabytes(MAX_IMAGE_BYTES)} limit for one image`);
      if (image.fault === 'magic') throw refuse(`${label} image ${i + 1} is not a real ${image.type.toUpperCase()} image`);
      total += image.bytes.length;
      if (total > MAX_SEND_IMAGE_BYTES) throw refuse(`the images in this Send come to over ${megabytes(MAX_SEND_IMAGE_BYTES)}, the limit for one Send`);
      const name = imageName(image);
      files.set(name, image.bytes);
      return name;
    });
    return { ...rest, images: names };
  };
  return {
    answers: Array.isArray(answers) ? answers.map((a, i) => convert(a, `answer ${a && a.id ? a.id : i + 1}`)) : answers,
    comments: Array.isArray(comments) ? comments.map((c, i) => convert(c, `comment ${i + 1}`)) : comments,
    files,
  };
}

/** The stored-name list an answer or comment keeps: names of the stored shape only, the
 * key absent when there are none. What `applySubmit` (src/board.mjs) copies onto the board,
 * so a submit that reaches it without `decodeSubmitImages` cannot store a path. */
export function storedImages(images) {
  const names = Array.isArray(images) ? images.filter(n => typeof n === 'string' && IMAGE_NAME.test(n)) : [];
  return names.length ? { images: names } : {};
}

/** Every image name `board`'s answers, comments and strip shots' thumbs hold. */
export function boardImageNames(board) {
  const names = new Set();
  for (const a of Object.values(board.answers || {})) for (const n of (a && a.images) || []) names.add(n);
  for (const c of board.comments || []) for (const n of c.images || []) names.add(n);
  for (const b of board.blocks || []) {
    if (b.kind !== 'strip') continue;
    for (const shot of b.shots || []) if (typeof shot.thumb === 'string' && IMAGE_NAME.test(shot.thumb)) names.add(shot.thumb);
  }
  return names;
}

const MAX_THUMB_BYTES = 32 * 1024;
const MAX_THUMB_WIDTH = 320;
const MAX_THUMB_HEIGHT = 2 * MAX_THUMB_WIDTH;

const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function pngSize(bytes) {
  if (bytes.length < 24 || bytes.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function jpegSize(bytes) {
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    if (marker === 0xff) { i += 1; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = bytes.readUInt16BE(i + 2);
    if (JPEG_SOF.has(marker)) return i + 9 <= bytes.length ? { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) } : null;
    i += 2 + length;
  }
  return null;
}

/** A strip shot's `thumb` data URL as the image to store, `{ name, bytes }`, or `{ fault }`
 * saying why it is not a thumbnail: a PNG or JPEG of at most MAX_THUMB_BYTES decoded,
 * MAX_THUMB_WIDTH pixels wide and MAX_THUMB_HEIGHT tall. A JPEG whose height its frame header
 * leaves to later (0) has no readable size. */
export function decodeThumb(url) {
  const image = parseImageDataUrl(url, { types: ['png', 'jpeg'], maxBytes: MAX_THUMB_BYTES });
  if (image.fault === 'type') return { fault: 'must be a PNG or JPEG data URL, data:image/png;base64,… or data:image/jpeg;base64,…' };
  if (image.fault === 'size') return { fault: `is ${image.size} bytes, over the ${MAX_THUMB_BYTES}-byte (32 KiB) cap` };
  const kind = image.type.toUpperCase();
  if (image.fault === 'magic') return { fault: `is not a real ${kind} image` };
  const size = image.type === 'png' ? pngSize(image.bytes) : jpegSize(image.bytes);
  if (!size || !size.width || !size.height) return { fault: `is a ${kind} whose size cannot be read` };
  if (size.width > MAX_THUMB_WIDTH) return { fault: `is ${size.width}px wide, over the ${MAX_THUMB_WIDTH}px cap` };
  if (size.height > MAX_THUMB_HEIGHT) return { fault: `is ${size.height}px tall, over the ${MAX_THUMB_HEIGHT}px cap` };
  return { name: imageName(image), bytes: image.bytes };
}
