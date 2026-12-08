// Reader for the container format of YouTube's streaming responses ("UMP"): a sequence of parts,
// each with a type and a length. Used only to *describe* responses in measurements (which parts came,
// how large, whether the server asked the player to wait) – nothing is changed or sent.
//
// Part type names and the field meanings below follow the open-source "googlevideo" library
// (LuanRT/googlevideo, MIT). They are not documented by YouTube; treat them as labels, the numbers
// in the output are what was actually received.

/** UMP's own variable-length integer: the leading bits of the first byte give the length (1–5 bytes). */
export function readUmpVarint(buf, pos) {
  const b0 = buf[pos];
  if (b0 === undefined) return null;
  const size = b0 < 128 ? 1 : b0 < 192 ? 2 : b0 < 224 ? 3 : b0 < 240 ? 4 : 5;
  if (pos + size > buf.length) return null;
  let value;
  if (size === 1) value = b0;
  else if (size === 2) value = (b0 & 0x3f) + 64 * buf[pos + 1];
  else if (size === 3) value = (b0 & 0x1f) + 32 * (buf[pos + 1] + 256 * buf[pos + 2]);
  else if (size === 4) value = (b0 & 0x0f) + 16 * (buf[pos + 1] + 256 * (buf[pos + 2] + 256 * buf[pos + 3]));
  else value = buf.readUInt32LE(pos + 1);
  return { value, next: pos + size };
}

export const PART_NAMES = {
  10: 'ONESIE_HEADER', 11: 'ONESIE_DATA', 20: 'MEDIA_HEADER', 21: 'MEDIA', 22: 'MEDIA_END', 31: 'LIVE_METADATA', 32: 'HOSTNAME_CHANGE_HINT',
  35: 'NEXT_REQUEST_POLICY', 36: 'USTREAMER_VIDEO_AND_FORMAT_DATA', 37: 'FORMAT_SELECTION_CONFIG', 38: 'USTREAMER_SELECTED_MEDIA_STREAM',
  42: 'FORMAT_INITIALIZATION_METADATA', 43: 'SABR_REDIRECT', 44: 'SABR_ERROR', 45: 'SABR_SEEK', 46: 'RELOAD_PLAYER_RESPONSE', 47: 'PLAYBACK_START_POLICY',
  48: 'ALLOWED_CACHED_FORMATS', 49: 'START_BW_SAMPLING_HINT', 50: 'PAUSE_BW_SAMPLING_HINT', 51: 'SELECTABLE_FORMATS', 52: 'REQUEST_IDENTIFIER',
  53: 'REQUEST_CANCELLATION_POLICY', 54: 'ONESIE_PREFETCH_REJECTION', 55: 'TIMELINE_CONTEXT', 56: 'REQUEST_PIPELINING', 57: 'SABR_CONTEXT_UPDATE',
  58: 'STREAM_PROTECTION_STATUS', 59: 'SABR_CONTEXT_SENDING_POLICY', 60: 'LAWNMOWER_POLICY', 61: 'SABR_ACK', 62: 'END_OF_TRACK', 63: 'CACHE_LOAD_POLICY',
  64: 'LAWNMOWER_MESSAGING_POLICY', 65: 'PREWARM_CONNECTION', 66: 'PLAYBACK_DEBUG_INFO', 67: 'SNACKBAR_MESSAGE',
};

/** Top-level protobuf fields as { field: [values] } – varints as numbers, other wire types as byte lengths. */
export function protoFields(buf) {
  const fields = {};
  let pos = 0;
  const varint = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (pos >= buf.length) throw new Error('truncated');
      const b = buf[pos++];
      result += (b & 0x7f) * 2 ** shift;
      if (b < 128) return result;
      shift += 7;
      if (shift > 63) throw new Error('varint too long');
    }
  };
  try {
    while (pos < buf.length) {
      const key = varint();
      const field = Math.floor(key / 8);
      const wire = key % 8;
      let value;
      if (wire === 0) value = varint();
      else if (wire === 2) {
        const len = varint();
        value = `bytes(${len})`;
        pos += len;
      } else if (wire === 1) {
        value = 'fixed64';
        pos += 8;
      } else if (wire === 5) {
        value = 'fixed32';
        pos += 4;
      } else return { ...fields, _error: `wire type ${wire}` };
      (fields[field] ??= []).push(value);
    }
  } catch (error) {
    fields._error = error.message;
  }
  return fields;
}

/** Summary of one response: parts in order (consecutive MEDIA parts merged) and decoded control parts. */
export function describeUmp(buf) {
  const parts = [];
  const control = [];
  let pos = 0;
  while (pos < buf.length) {
    const type = readUmpVarint(buf, pos);
    if (!type) break;
    const size = readUmpVarint(buf, type.next);
    if (!size) break;
    const start = size.next;
    const end = start + size.value;
    const name = PART_NAMES[type.value] ?? `part-${type.value}`;
    const last = parts[parts.length - 1];
    if (last && last.name === name && name === 'MEDIA') {
      last.count++;
      last.bytes += size.value;
    } else parts.push({ name, count: 1, bytes: size.value });
    if (name !== 'MEDIA' && name !== 'MEDIA_HEADER' && name !== 'MEDIA_END' && end <= buf.length) {
      control.push({ name, fields: protoFields(buf.subarray(start, end)) });
    }
    if (end > buf.length) {
      parts.push({ name: 'TRUNCATED', count: 1, bytes: buf.length - start });
      break;
    }
    pos = end;
  }
  return { bytes: buf.length, parts, control };
}
