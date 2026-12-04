The link is one WebSocket per system process (`/link`). Both directions are ayepi request and response, declared in
`packages/core/src/link.ts`: `hubLinkSpec` is what a system calls on the hub, and `systemLinkSpec` is what the hub
calls on a system. Every endpoint has a short `ws` id, so frames stay small. Large content never rides in a frame: it
moves as a `ContentRef`, read a slice at a time (`content`) or uploaded in base64 chunks (`upload`), within the limits
the hub sends in its `Welcome` (`limits: { maxFrame, maxChunk, heartbeat }`).

<!-- generate: link-counts -->

**Handshake.** A system says `hello` with its name, instance, boot id and public key. A known key gets a nonce to
sign, and `prove` makes the socket that instance's connection and returns the `Welcome` (its config, a short-lived
HTTP token, whether to send its manifest). An unknown name or key starts pairing instead, unless it brings a valid
auto-pair secret; while the pairing waits, `pairingInfo` tells the pairing page about the system. These three are open.

**Guards.** Every other endpoint a system calls runs behind the `linkSession` guard, which refuses a socket that hasn't
finished the handshake (`packages/hub/src/link/handlers.ts`). The same guard enforces what the system declared in one
place (`packages/hub/src/link/grants.ts`):

- **capability:** an endpoint outside the base needs its capability in the system's `grants.hub` (the "Who" column
  names it);
- **calls:** a call to another system's fn needs `fns` and that fn or its system in `grants.calls`;
- **mode:** a fn declared `read` can't call or propose a write or delete fn, and `write` can't call a delete fn;
- **types and data:** a run whose fn declares the types it reads and writes asks for no others, and saves and removes
  only records of the types it writes;
- **models and spend:** the model roles and models it may use, and its per-run and per-day caps.

Inside the guard, an endpoint that names a run checks that the run is the calling system's own; the doc comments say
which. Each refusal is recorded, and too many in a window switch the system's fns off and tell the admins.

The "Input" and "Output" columns summarise the zod schemas: a named schema by its name in `@fnloom/core`, an object
as its fields. The last column is the endpoint's doc comment in `link.ts`, empty where it has none.

### Handshake (open)

<!-- generate: link-handshake -->

### Everything else a system calls on the hub

<!-- generate: link-linked -->

### What the hub calls on a system (`systemLinkSpec`)

The system serves these over its own connection; the SDK's runtime (`@fnloom/sdk/server`) implements them, so an
author writes the fns, hooks, resources and providers they reach rather than the endpoints.

<!-- generate: link-system -->
