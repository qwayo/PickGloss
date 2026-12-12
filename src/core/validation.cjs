'use strict';

const LIMITS = Object.freeze({ text: 12000, context: 6000, request: 40000, imageBytes: 15 * 1024 * 1024 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODES = Object.freeze(['context', 'independent', 'visual']);

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

function string(value, name, max = LIMITS.request) {
  if (typeof value !== 'string') throw failure('INVALID_INPUT', `${name}必须是文本。`);
  if (value.length > max) throw failure('INPUT_TOO_LONG', `${name}超过 ${max} 字符，请缩短后重试。`);
  return value;
}

function uuid(id) {
  if (typeof id !== 'string' || !UUID.test(id)) throw failure('INVALID_ID', '解释会话标识无效。');
  return id.toLowerCase();
}

function pngBase64(dataURL) {
  if (typeof dataURL !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataURL)) {
    throw failure('INVALID_IMAGE', '截图必须是 PNG 数据。');
  }
  const encoded = dataURL.slice('data:image/png;base64,'.length);
  if (encoded.length > Math.ceil(LIMITS.imageBytes / 3) * 4) throw failure('IMAGE_TOO_LARGE', '截图超过 15 MiB，请缩小框选区域。');
  // 正则已检查全部字符和填充位置。完整的四字符组可逆，只有带填充的末组需要核对未使用的位。
  const tail = encoded.slice(-4);
  if (encoded.length % 4 !== 0 || (tail.endsWith('=') && Buffer.from(tail, 'base64').toString('base64') !== tail)) {
    throw failure('INVALID_IMAGE', '截图 PNG 数据无效。');
  }
  return encoded;
}

function pngBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || buffer.length > LIMITS.imageBytes ||
      !buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      buffer.toString('ascii', 12, 16) !== 'IHDR' || buffer.readUInt32BE(16) === 0 || buffer.readUInt32BE(20) === 0) {
    throw failure('INVALID_IMAGE', '截图 PNG 数据无效。');
  }
  return buffer;
}

function checkPng(dataURL) {
  // 消息原样发送数据 URL。前 44 个 Base64 字符覆盖头部检查所需的 33 字节。
  pngBytes(Buffer.from(pngBase64(dataURL).slice(0, 44), 'base64'));
}

function png(dataURL) {
  return pngBytes(Buffer.from(pngBase64(dataURL), 'base64'));
}

module.exports = { LIMITS, MODES, failure, string, uuid, png, checkPng, pngBytes };
