# TATA LINK — consent-based device-linking foundation

TATA LINK is an early server foundation for linking devices when each device owner manually enters the shared pairing code. It is not a finished remote-control application.

## Current capabilities
- `GET /health` — service health and live connection count
- `POST /api/pair` — register a device using the shared pairing code
- `GET /api/devices` — list devices in the same pairing group
- `POST /api/unpair` — revoke the calling device's own pairing
- Authenticated WebSocket signaling relay for `offer`, `answer`, `ice-candidate`, and `ping`
- Pairing-attempt and WebSocket message rate limits
- Signed, expiring device tokens

## Consent and privacy
Each device must be operated by its owner and paired manually. Keep the pairing code private and share it only with devices you intend to link. A device can revoke its own pairing at any time.

This foundation does **not** implement screen capture, audio capture, accessibility control, notification access, hidden background monitoring, or remote filesystem access. It does not yet implement a complete peer session approval UI in the Android client.

## Important limitations
- Pairing records are currently held in server memory. A server restart or redeploy clears them, so devices may need to pair again.
- The Android app currently provides pairing, device listing, and local unlinking. It does not yet establish a complete peer-to-peer session.
- This is a development foundation, not a security-audited production product.

## Run locally
1. Install Node.js 20 or newer.
2. Set `PAIR_CODE` to a random value of at least 16 characters.
3. Set `TOKEN_SECRET` to a random value of at least 32 characters.
4. Run `npm install` and `npm start`.
5. Open `http://localhost:3000`.

## Railway deployment
- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/health`
- Set `PAIR_CODE` and `TOKEN_SECRET` as private Railway variables. Never commit them or share them in chat.

## API examples
Pair a device:
```json
{"pairCode":"your-private-pair-code","deviceName":"My phone"}
```

Use the returned token as `Authorization: Bearer <token>` for the device-list and unpair endpoints. The unpair endpoint revokes only the device represented by that token; a request cannot remove a different device by supplying its ID.
