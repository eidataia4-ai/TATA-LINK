# TATA LINK — server foundation

This repository contains the first server-side foundation for a consent-based Android device-linking project.

## Included
- Health endpoint: `GET /health`
- Pairing endpoint: `POST /api/pair`
- Signed device tokens with expiry
- Authenticated WebSocket relay for connection setup and explicitly initiated messages
- Minimal status page

## Not included
This is **not** a finished remote-control product and does not provide screen capture, accessibility control, notification access, background monitoring, or file-system access. Those require a separate Android client, clear user-facing permission prompts, and ongoing consent on each device.

## Run locally
1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env`.
3. Set `PAIR_CODE` to a random value of at least 16 characters and `TOKEN_SECRET` to a random value of at least 32 characters.
4. Run `npm install` then `npm start`.
5. Open `http://localhost:3000`.

## API
`POST /api/pair` JSON:
```json
{"pairCode":"your-pair-code","deviceName":"My phone"}
```
Returns a device ID and signed token. Keep the token private.

`GET /api/devices` requires `Authorization: Bearer <token>`.

`POST /api/unpair` requires the same header. JSON may include `deviceId`.

WebSocket: `/ws?token=<token>`. Supported relay message types are `offer`, `answer`, `ice-candidate`, `clipboard`, `file-offer`, and `ping`. Payloads are relayed to an already paired, connected peer only.

## Render
Create a Node web service from this repository:
- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/health`
- Environment variables: `PAIR_CODE` and `TOKEN_SECRET` (store them as private secrets; do not commit `.env`).
