import { HttpError } from '../lib/http.js';

export const sttLocale = (lang) => (lang === 'en' ? 'en-US' : 'ar-EG');

const xmlEscape = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

/** Wrap raw PCM16 mono 16 kHz in a WAV header (Azure short-audio REST expects WAV). */
export function pcmToWav(pcm, sampleRate = 16000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Azure AI Speech: speech-to-text (short audio REST) and neural text-to-speech, incl. Egyptian Arabic voices. */
export function createAzureSpeech(cfg, fetchImpl = fetch) {
  const ensure = () => {
    if (!cfg.speech.key) throw new HttpError(503, 'speech_not_configured', 'Speech service is not configured on the server');
  };

  async function recognizeOnce(wav, locale) {
    const url = `https://${cfg.speech.region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${locale}&format=detailed`;
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': cfg.speech.key,
          'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000',
          Accept: 'application/json',
        },
        body: wav,
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new HttpError(504, 'stt_timeout', 'Speech recognition timed out');
    }
    if (!res.ok) throw new HttpError(502, 'stt_upstream_error', `Speech recognition error ${res.status}`);
    const d = await res.json();
    if (d.RecognitionStatus !== 'Success' || !d.NBest?.length) return { locale, text: '', confidence: 0, status: d.RecognitionStatus || 'NoMatch' };
    const best = d.NBest[0];
    return { locale, text: best.Display || d.DisplayText || '', confidence: best.Confidence ?? 0, status: 'Success' };
  }

  /** language: 'ar-EG' | 'ar' | 'en' | 'auto' (auto = run Arabic + English in parallel, keep the more confident). */
  async function stt(pcm, language = 'auto') {
    ensure();
    if (pcm.length < 3200) return { text: '', language: null, status: 'TooShort' }; // < 0.1 s
    const wav = pcmToWav(pcm);
    const locales = language === 'auto' ? ['ar-EG', 'en-US'] : [sttLocale(language)];
    const results = await Promise.all(locales.map((l) => recognizeOnce(wav, l)));
    const best = results.filter((r) => r.text).sort((a, b) => b.confidence - a.confidence)[0];
    if (!best) return { text: '', language: null, status: 'NoMatch' };
    return { text: best.text, language: best.locale === 'en-US' ? 'en' : 'ar-EG', confidence: best.confidence, status: 'Success' };
  }

  /** Returns raw PCM16 mono 16 kHz — the format the glasses' I2S speaker path plays directly. */
  async function tts(text, language = 'ar-EG', { rate = '0%' } = {}) {
    ensure();
    const en = language === 'en';
    const voice = en ? cfg.speech.voiceEn : cfg.speech.voiceAr;
    const lang = en ? 'en-US' : 'ar-EG';
    const ssml = `<speak version="1.0" xml:lang="${lang}"><voice name="${voice}"><prosody rate="${rate}">${xmlEscape(text)}</prosody></voice></speak>`;
    let res;
    try {
      res = await fetchImpl(`https://${cfg.speech.region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': cfg.speech.key,
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'raw-16khz-16bit-mono-pcm',
          'User-Agent': 'smartglasses-backend',
        },
        body: ssml,
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new HttpError(504, 'tts_timeout', 'Speech synthesis timed out');
    }
    if (!res.ok) throw new HttpError(502, 'tts_upstream_error', `Speech synthesis error ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  return { stt, tts };
}
