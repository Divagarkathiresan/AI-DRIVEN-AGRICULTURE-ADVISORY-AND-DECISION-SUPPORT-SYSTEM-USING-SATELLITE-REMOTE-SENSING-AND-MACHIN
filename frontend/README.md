# Smart Agriculture Advisory frontend

The Expo app connects farmers and produce buyers to the repository's FastAPI backend.

## Setup

1. Use the Node version in `.nvmrc` (`22.23.1`). The package declares a minimum of `20.19.4`. Run tests with Node 24 for built-in TypeScript support.
2. Run `npm ci` from `frontend/`.
3. Start the backend using the repository README. Set `EXPO_PUBLIC_API_BASE_URL` in `frontend/.env.local` to the backend URL your browser, emulator, or device can reach, such as `http://127.0.0.1:8000` on the same computer.
4. If using Google Maps, set `GOOGLE_MAPS_ANDROID_API_KEY` for Android and `GOOGLE_MAPS_WEB_API_KEY` for web. Both fall back to `GOOGLE_MAPS_API_KEY`. These are the variables read by `app.config.js`. iOS uses Apple Maps. Restrict each Google key to its intended app or web origin.

## Run

- Web with `npm run web`.
- Android with `npm run android` and a configured Android emulator or device.
- iOS with `npm run ios` on macOS with Xcode and an iOS simulator or device.

The native commands build a development client with `react-native-maps`. Once installed, start the Metro server with `npm start`.

## Checks

```sh
npm run typecheck
npm run lint
npm test
```
