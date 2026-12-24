/** source/server.ts */
import http from 'http';
import { createApp } from './app';
import { loadSettings, LAMPORTS_PER_SOL } from './config';
import { hssnRoutes, sonicRoutes } from './routes/api';
import { ClaimService } from './services/claims';
import { ClaimStore } from './services/claimStore';
import { SolanaPayout } from './services/solanaPayout';

const SETTLE_EVERY_MS = 30_000;

const settings = loadSettings();

const startSonic = () => {
  const { limits, captcha } = settings;
  const claims = new ClaimService(
    new ClaimStore(settings.claimsDbPath),
    new SolanaPayout(settings.rpcUrl, settings.keypairPath),
    limits
  );
  const settle = async () => {
    await claims.settleOutstanding().catch((error) => console.error('open claims could not be settled:', error));
    setTimeout(settle, SETTLE_EVERY_MS);
  };
  settle();

  console.log(
    `Claims per ${limits.windowMs / 3_600_000} h: 1 per wallet, ${limits.perIp} per IP, ${limits.perDevice} per device. ` +
      `Daily cap: ${limits.dailyCapLamports / LAMPORTS_PER_SOL} SOL. CAPTCHA: ${captcha.hostnames.join(', ')}, action ${captcha.action}`
  );
  if (!captcha.secret) console.error('SECRETKEY is not set: every website claim will be refused');
  if (!settings.apiKey) console.error('SONIC_API_KEY is not set: every partner claim will be refused');
  return sonicRoutes(settings, claims);
};

const api = process.env.USE_CONTROLLER == 'sonic' ? startSonic() : hssnRoutes();

/** Server */
const PORT: any = process.env.PORT ?? 4000;
http.createServer(createApp(api)).listen(PORT, settings.host, () => console.log(`The server is running on ${settings.host}:${PORT}`));
