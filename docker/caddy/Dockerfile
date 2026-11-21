# Caddy in front of the app for HTTPS. Provider-neutral: the DNS plugin is a
# build argument (any module from https://github.com/caddy-dns), and the TLS
# mode is picked at runtime (see Caddyfile).
FROM caddy:2.10-builder AS builder
# e.g. github.com/caddy-dns/cloudflare, github.com/caddy-dns/route53.
# Empty builds plain Caddy (enough for TLS_MODE=internal or files).
ARG DNS_PLUGIN=
RUN xcaddy build ${DNS_PLUGIN:+--with ${DNS_PLUGIN}}

FROM caddy:2.10
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
COPY Caddyfile /etc/caddy/Caddyfile
