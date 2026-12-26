import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Load KEY=VALUE lines from a .env file without overriding real environment variables. */
export function loadDotEnv(file = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

export function buildConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const cfg = {
    env: nodeEnv,
    simulation: nodeEnv === 'development' && env.SIMULATION === '1',
    // Local demo only: skip the email and contact codes. Has no effect outside simulation.
    skipCodes: nodeEnv === 'development' && env.SIMULATION === '1' && env.SKIP_CODES === '1',
    isProd: nodeEnv === 'production',
    isTest: nodeEnv === 'test',
    port: Number(env.PORT || 8080),
    publicBaseUrl: env.PUBLIC_BASE_URL || 'http://localhost:8080',
    databasePath: env.DATABASE_PATH || './data/smartglasses.db',
    jwtSecret: env.JWT_SECRET || '',
    accessTtlS: Number(env.ACCESS_TOKEN_TTL_S || 900),
    refreshTtlDays: Number(env.REFRESH_TOKEN_TTL_DAYS || 30),
    liveWindowS: Number(env.LIVE_WINDOW_S || 60),
    defaultRetentionDays: Number(env.DEFAULT_RETENTION_DAYS || 30),
    ai: {
      geminiKey: env.GEMINI_API_KEY?.trim(),
      geminiModel: env.GEMINI_MODEL || "gemini-3.1-flash-lite",
      anthropicKey: env.ANTHROPIC_API_KEY || '',
      modelFast: env.AI_MODEL_FAST || 'claude-haiku-4-5',
      modelRead: env.AI_MODEL_READ || 'claude-sonnet-4-6',
    },
    speech: {
      key: env.AZURE_SPEECH_KEY || '',
      region: env.AZURE_SPEECH_REGION || 'westeurope',
      voiceAr: env.TTS_VOICE_AR || 'ar-EG-SalmaNeural',
      voiceEn: env.TTS_VOICE_EN || 'en-US-JennyNeural',
    },
    maps: {
      googleKey: env.GOOGLE_MAPS_API_KEY || '',
      nominatimUA: env.NOMINATIM_USER_AGENT || 'SmartGlassesForVI/0.1',
    },
    fcm: {
      projectId: env.FCM_PROJECT_ID || '',
      clientEmail: env.FCM_CLIENT_EMAIL || '',
      privateKey: (env.FCM_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    },
    twilio: {
      sid: env.TWILIO_ACCOUNT_SID || '',
      token: env.TWILIO_AUTH_TOKEN || '',
      from: env.TWILIO_FROM_NUMBER || '',
    },
    email: {
      sendgridKey: env.SENDGRID_API_KEY || '',
      from: env.EMAIL_FROM || 'no-reply@example.com',
    },
  };
  if (cfg.isProd && cfg.jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be set to at least 32 characters in production');
  }
  if (!cfg.jwtSecret) cfg.jwtSecret = randomBytes(48).toString('base64url');
  if(cfg.simulation){
    cfg.twilio={};cfg.fcm={};cfg.email={};
    cfg.databasePath=':memory:';
  }
  return cfg;
}
