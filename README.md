# HyperGrid Faucet API

This Faucet API endpoint allows HyperGrid Testent Grid operatrs to request SOL for their users / wallets.

## Install pm2

```
npm i -g pm2
```

## Install Dependencies

```
npm i
```

## Dev

```
npm run dev
```

## Build

```
npm run build
```

## Test

```
npm test
```

## Settings

Set these in `.env` and restart the service. A limit that isn't a whole number stops the service at startup.

| Name | Default | What it is |
| --- | --- | --- |
| `USE_CONTROLLER` | | `sonic` for the Sonic faucet |
| `SECRETKEY` | | Turnstile secret key. Without it, every website claim is refused |
| `TURNSTILE_HOSTNAMES` | `faucet.sonicsvm.org` | Hostnames of the website, separated by commas |
| `TURNSTILE_ACTION` | `faucet-claim` | The `action` of the website's Turnstile widget |
| `SONIC_API_KEY` | | Key for partner services. Without it, every partner claim is refused |
| `CLAIM_WINDOW_HOURS` | `8` | A wallet can claim once in this time |
| `CLAIMS_PER_IP` | `3` | Website claims per IP address in this time |
| `CLAIMS_PER_DEVICE` | `1` | Website claims per device in this time |
| `DAILY_CAP_SOL` | `500` | The most that everyone together can claim in 24 hours. `0` stops all payouts |
| `CLAIMS_DB_PATH` | `data/claims.sqlite` | The record of all claims, kept for 30 days. Keep this file when you update the service |
| `HOST`, `PORT` | `127.0.0.1`, `4000` | Where the service listens |
| `SOLANA_RPC_URL` | `http://127.0.0.1:8899` | |
| `FAUCET_KEYPAIR_PATH` | `/home/ubuntu/.config/solana/id.json` | |
| `COMMON_BOT_SLACK_TOKEN` | | Needed to start the service |

The nginx in front of the service must set the visitor's address:

```
proxy_set_header X-Real-IP $remote_addr;
```

## Website claims

`GET /airdrop/<wallet>/<SOL, at most 5>/<Turnstile token>?device=<random UUID that the website keeps in the browser>`

| Status | Answer |
| --- | --- |
| 200 | `{ "status": "ok", "data": "<signature>" }` |
| 202 | `{ "status": "pending", "data": "<signature>" }`: sent, but not confirmed yet. Don't claim again |
| 400, 401, 409, 503 | `{ "error": "<what to tell the visitor>" }` |
| 429 | `{ "message": "<which limit, and when it ends>" }` |

## Run Scripts on Server

```
pm2 start
```

## Check Scripts Logs on Server

```
pm2 logs
```
