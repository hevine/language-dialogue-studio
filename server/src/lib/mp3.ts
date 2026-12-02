/**
 * MP3 帧时长解析（纯 Node，无 ffmpeg 依赖）。
 *
 * 为什么需要它：Edge TTS 返回的 SentenceBoundary 之和只覆盖「发声部分」，
 * 不含句首句尾静音，比真实音频短 100~250ms。时间轴用它会让每句字幕与声音
 * 逐句累积错位；豆包 TTS 的 mp3 同样需要精确总长。这里直接遍历 MPEG 帧头算。
 */
const BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const RATES_V1 = [44100, 48000, 32000, 0];
const RATES_V2 = [22050, 24000, 16000, 0];
const RATES_V25 = [11025, 12000, 8000, 0];

/** 返回音频时长（毫秒）；无法识别时返回 0，调用方自行兜底 */
export function mp3DurationMs(buffer: Buffer): number {
  let offset = 0;
  if (buffer.length > 10 && buffer.subarray(0, 3).toString() === 'ID3') {
    const size = ((buffer[6] & 0x7f) << 21) | ((buffer[7] & 0x7f) << 14) | ((buffer[8] & 0x7f) << 7) | (buffer[9] & 0x7f);
    offset = 10 + size;
  }
  let totalSamples = 0;
  let sampleRate = 0;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff || (buffer[offset + 1] & 0xe0) !== 0xe0) { offset += 1; continue; }
    const versionBits = (buffer[offset + 1] >> 3) & 0x03;
    const layerBits = (buffer[offset + 1] >> 1) & 0x03;
    const bitrateIndex = (buffer[offset + 2] >> 4) & 0x0f;
    const rateIndex = (buffer[offset + 2] >> 2) & 0x03;
    const padding = (buffer[offset + 2] >> 1) & 0x01;
    // layer 必须是 Layer III，非法 bitrate/samplerate 视为伪同步字，跳过一字节重找
    if (layerBits !== 0x01 || bitrateIndex === 0 || bitrateIndex === 0x0f || rateIndex === 0x03) { offset += 1; continue; }
    const v1 = versionBits === 0x03;
    const v2 = versionBits === 0x02;
    const bitrate = (v1 ? BITRATES_V1_L3 : BITRATES_V2_L3)[bitrateIndex] * 1000;
    const rate = (v1 ? RATES_V1 : v2 ? RATES_V2 : RATES_V25)[rateIndex];
    if (!bitrate || !rate) { offset += 1; continue; }
    const samplesPerFrame = v1 ? 1152 : 576;
    const frameLength = Math.floor((samplesPerFrame / 8) * bitrate / rate) + padding;
    if (frameLength < 4) { offset += 1; continue; }
    totalSamples += samplesPerFrame;
    sampleRate = rate;
    offset += frameLength;
  }
  return sampleRate ? Math.round((totalSamples / sampleRate) * 1000) : 0;
}
