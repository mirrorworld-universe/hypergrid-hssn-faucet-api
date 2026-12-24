import express, { NextFunction, Request, Response, Router } from 'express';
import bot_ctl from '../controllers/bot_ctl';
import { createSonicController } from '../controllers/api';
import cosmos from '../controllers/api.hssn';
import { Settings } from '../config';
import { ClaimService } from '../services/claims';

type Handler = (req: Request, res: Response) => Promise<unknown>;

// Express 4 doesn't catch what an async handler throws.
const handle = (handler: Handler) => (req: Request, res: Response, next: NextFunction) => {
  handler(req, res).catch(next);
};

export const sonicRoutes = (settings: Settings, claims: ClaimService): Router => {
  const router = express.Router();
  const sonic = createSonicController(settings, claims);
  router.get('/test', (req, res) => res.send('hello world for sonic'));
  // The token is optional in the path only so that a request without one gets a clear answer.
  router.get('/airdrop/:user/:amount/:token?', handle(sonic.airdrop));
  router.get('/wallets-count', handle(sonic.walletsCount));
  router.post('/airdrop', handle(sonic.airdropWithApikey));
  router.post('/slack/send_message', bot_ctl.sendMessage);
  return router;
};

export const hssnRoutes = (): Router => {
  const router = express.Router();
  router.get('/test', (req, res) => res.send('hello world for hssn'));
  router.get('/airdrop/:user/:amount/:token', cosmos.airdrop);
  router.get('/wallets-count', cosmos.walletsCount);
  router.post('/airdrop', cosmos.airdropWithApikey);
  return router;
};
