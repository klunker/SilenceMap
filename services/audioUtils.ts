import { Blob } from '@google/genai';

// Simple linear interpolation to downsample to 16kHz
export function downsampleTo16k(buffer: Float32Array, sampleRate: number): Float32Array {
  if (sampleRate === 16000) return buffer;
  const ratio = sampleRate / 16000;
  const newLength = Math.round(buffer.length / ratio);
  const result = new Float32Array(newLength);
  
  for (let i = 0; i < newLength; i++) {
    const originalIndex = i * ratio;
    const index1 = Math.floor(originalIndex);
    const index2 = Math.ceil(originalIndex);
    const weight = originalIndex - index1;
    
    if (index1 >= buffer.length) break;
    
    const val1 = buffer[index1];
    const val2 = index2 < buffer.length ? buffer[index2] : val1;
    
    result[i] = val1 * (1 - weight) + val2 * weight;
  }
  return result;
}

// Convert Float32Array from AudioContext to 16-bit PCM for Gemini
export function pcmToBase64(data: Float32Array): string {
  const l = data.length;
  const int16 = new Int16Array(l);
  for (let i = 0; i < l; i++) {
    // Clamp values between -1 and 1 and scale to Int16 range
    const s = Math.max(-1, Math.min(1, data[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
  }
  
  let binary = '';
  const bytes = new Uint8Array(int16.buffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

// Create a Blob object formatted for Gemini Live API
export function createAudioBlob(data: Float32Array): Blob {
  return {
    data: pcmToBase64(data),
    mimeType: 'audio/pcm;rate=16000',
  };
}

// Decode Base64 PCM from Gemini back to AudioBuffer
export async function decodeAudioData(
  base64Data: string,
  ctx: AudioContext,
  sampleRate: number = 24000
): Promise<AudioBuffer> {
  const binaryString = atob(base64Data);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  
  const dataInt16 = new Int16Array(bytes.buffer);
  const numChannels = 1;
  const frameCount = dataInt16.length / numChannels;
  
  const buffer = ctx.createBuffer(numChannels, frameCount, sampleRate);
  const channelData = buffer.getChannelData(0);
  
  for (let i = 0; i < frameCount; i++) {
    channelData[i] = dataInt16[i] / 32768.0;
  }
  
  return buffer;
}

// Calculate Decibels from time-domain data
export function calculateDecibels(dataArray: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < dataArray.length; i++) {
    const value = (dataArray[i] - 128) / 128; // Normalize to -1..1
    sum += value * value;
  }
  const rms = Math.sqrt(sum / dataArray.length);
  // Simple calibration to map RMS to roughly 30-100dB range
  const db = 20 * Math.log10(rms) + 100; 
  return Math.max(30, Math.min(120, db));
}