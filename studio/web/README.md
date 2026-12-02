# Web preview (local development)

This is an experimental single-user, simulation-only entry point. It binds to 127.0.0.1 and uses a separate data directory. It has not been reviewed or approved for public deployment. Do not point it at an existing desktop data directory. Desktop mode is unchanged.

Build with `npm run build`. With Node 22.18 or later, set `AOM_WEB_DATA` to a new private directory, `AOM_WEB_ORIGIN` to the exact browser origin (`http://127.0.0.1:4173` for local testing), and `AOM_WEB_PASSWORD` to a unique password of at least 20 characters, then run `node web/server.mjs`. Keep the password out of shell history and source control. The server binds only to loopback. For any remote deployment, terminate HTTPS at a properly configured reverse proxy, set the exact HTTPS origin, restrict administration, and store data on a persistent disk. Do not expose the Node port directly.

`node web/smoke.mjs` uses a temporary database and exercises authentication, simulation, project approval, attachment scoping, and restart persistence. `node web/ui-smoke.mjs` additionally uses installed Chrome to exercise the login and simulated-project UI. These checks do not replace full browser acceptance or a security review.

Real provider, local folder, credential, and transcription operations are unavailable to this server. Project work and attachments are created only under its data directory. A future Windows executor requires an independent design and explicit local consent.
