# Running the two nodes on real hosts (SHP v0.2)

> Scope: how to run the two-node handshake on a LAN or public host.
> Chinese: [`../deploy-real.md`](../deploy-real.md)
> **Not run yet.** These steps were tested on loopback only. The proxy configurations are untested examples. For the RC5 procedure (SHP v0.1), read this file at the tag `p0-rc5`; its evidence does not carry over to v0.2.

## 1. Who holds which key

| Host | Gets | Never gets |
|---|---|---|
| Owner machine | `identity.mjs` state directory; the recovery key goes to offline storage | – |
| Node | `current/server/` only: node key, identity log, pin, signed worlds | admin, author or recovery key; another node's key; a CA key |
| Browser | client build with compiled-in trust anchors | any private key |

Do not copy `.p0-tls/` to a host. It is a loopback test fixture.

## 2. Create an identity (owner machine)

Each world directory needs a `world.json` whose `id`, `author.did` and `portals[].target` already contain the final host names. Signed bytes are never rewritten later.

```bash
umask 077; for f in owner node recovery; do openssl rand -base64 32 > $f.pass; done
```

```bash
node scripts/identity.mjs init --state ./alice-state --id did:web:alice.example.org \
  --recovery-out /Volumes/offline/alice.recovery.key.json \
  --world pixel-rooftop=./bundles/pixel-rooftop --passphrase-file owner.pass \
  --node-passphrase-file node.pass --recovery-passphrase-file recovery.pass
```

Only `node.pass` goes to the node. The tool refuses a node passphrase that equals one of the others. Keep `recovery.pass` apart from the recovery key.

Export the anchor for the client:

```bash
node scripts/identity.mjs export-pin --state ./alice-state --days 90
```

Put the anchors of all identities into one file, `{"trust":1,"anchors":[…]}`, and build the client with it:

```bash
CHOROWEAVE_TRUST_FILE=./trust.json pnpm build
```

The output is `apps/playground/dist-live`. Rebuild before an anchor expires, and after every recovery.

## 3. Start a node

Copy the content of `alice-state/current/server/` to the node, readable only by the service user. The node that serves the client also needs `apps/playground/dist-live`. Then, with Node 24.24.0 or newer:

```bash
node scripts/serve-node.mjs --state /srv/choroweave/server --host 0.0.0.0 --port 443 \
  --cert /etc/tls/fullchain.pem --key /etc/tls/privkey.pem --passphrase-file /run/secrets/node \
  --client-dist apps/playground/dist-live
```

This is the simplest safe setup: the node terminates TLS itself and accepts only TLS 1.3 with X25519MLKEM768. Restart it after a rotation, a publication or a certificate renewal.

## 4. Behind a reverse proxy

The proxy is then the TLS endpoint, so **the proxy** must enforce the group. Otherwise recorded traffic is not protected against quantum computers. Keep upstream verification on.

nginx, built with OpenSSL 3.5 or newer:

```nginx
server {
  listen 443 ssl;
  server_name alice.example.org;
  ssl_certificate     /etc/tls/fullchain.pem;
  ssl_certificate_key /etc/tls/privkey.pem;
  ssl_protocols       TLSv1.3;
  ssl_ecdh_curve      X25519MLKEM768;
  location / {
    proxy_pass https://127.0.0.1:9443;
    proxy_ssl_protocols TLSv1.3;
    proxy_ssl_conf_command Groups X25519MLKEM768;
    proxy_ssl_server_name on;
    proxy_ssl_name alice.example.org;
    proxy_ssl_verify on;
    proxy_ssl_trusted_certificate /etc/tls/upstream-ca.pem;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }
}
```

Caddy 2.10 or newer: use `tls … { protocols tls1.3; curves x25519mlkem768 }` for the site and `tls_server_name` plus `tls_trust_pool` for the upstream. Never use `tls_insecure_skip_verify`.

Start the node with `--port 9443 --trusted-proxy 127.0.0.1`. Without it, all visitors share one rate limit. The proxy must not compress, rewrite or cache responses.

## 5. Check from outside

The first command must succeed. The other two must fail. They need an OpenSSL 3.5 command line; the `openssl` of macOS is LibreSSL and cannot do this.

```bash
openssl s_client -connect alice.example.org:443 -tls1_3 -groups X25519MLKEM768 </dev/null
```

```bash
openssl s_client -connect alice.example.org:443 -tls1_3 -groups X25519 </dev/null
```

```bash
openssl s_client -connect alice.example.org:443 -tls1_2 </dev/null
```

Then run the browser measurements with `P0_PERF_REMOTE=1`; [`scripts/perf-p0.mjs`](../../scripts/perf-p0.mjs) lists the variables. With a private CA also set `P0_PERF_CA` to its certificate. The check uses the DNS or hosts file of the machine; `P0_HOST_RESOLVER` changes only Chrome. `--validate-only` proves DNS and TLS only.

## 6. Known limit for public hosts

The P0 viewer still opens two fixed worlds (`LIVE` in `apps/playground/src/main.js`: `alice.example:8443` and `hana.example:8444`). A LAN test must therefore use these names and ports instead of the ones in §2 and §3: identities `did:web:alice.example%3A8443` and `did:web:hana.example%3A8444`, the same ports in every manifest URL and issuer, certificates from a private CA that the browser trusts, and both names mapped to the hosts. A public domain needs a small viewer change that chooses the start world; this is not part of the security work.

## 7. Checklist

- [ ] The recovery key is offline, and a second copy exists.
- [ ] No host has the `owner/` directory or a CA key.
- [ ] Only the TLS port is open; an internal node port stays on loopback.
- [ ] Clocks are synchronised. Descriptors allow 120 s of difference.
- [ ] The anchor expiry is in a calendar.
- [ ] Logs do not contain arrive tokens or secrets.
- [ ] Limits are set: `P0_RATE_LIMIT` (60 per 10 s), `P0_SESSION_QUOTA` (3 per 10 min), `P0_TOKEN_TTL_MS` (5000).

For G0 evidence, record the topology, certificate issuer, TLS group, commit and results as described in [`g0-evidence.md`](g0-evidence.md).
