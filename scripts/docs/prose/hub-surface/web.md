The web API is `hubWebSpec` (`packages/core/src/web.ts`), merged from one slice per area; the hub serves each slice
from its own plugin (`packages/hub/src/api/web/`). Every endpoint is served on `/api/<name>` over HTTP (`POST` unless
the table says `GET`) and on the `/ws` socket by its `ws` id, except the ones marked "HTTP only" (a cookie, a redirect
or a file). Event channels are on the socket only.

<!-- generate: web-counts -->

**Guards.** "signed in" is the `bearerAuth` guard (a valid access token); "admin" is `adminOnly`, which refuses anyone
who isn't an admin. Inside an endpoint the hub also applies the person's access (what they may see) and checks that
what they name is theirs. A few endpoints are open: the setup and sign-in ones.

"Hub fn" names the hub fn that runs the same operation, so the chat model can do it too. The plain HTTP routes outside
the spec (health checks, presigned files, API docs, hub MCPs, systems' client builds, OAuth and SSO returns, and the
`/link` socket) are listed in `packages/hub/src/api/http.ts`.

<!-- generate: web-api -->
