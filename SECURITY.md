# Security and privacy

Studio is a pre-alpha desktop preview. See [the implementation and verification record](docs/README.md) for current boundaries. Report vulnerabilities privately to the maintainer via GitHub private vulnerability reporting if enabled, otherwise request a private channel without publishing exploit details or secrets.

Design requirements: local-first storage; explicit workspace roots; no automatic sharing of unrelated files or messages; scoped per-agent identity and permissions; native approval forwarding; explicit user authorization for destructive/external actions; bounded loops and cancellation; secret redaction. Never harvest browser cookies, bypass subscription limits, intercept credentials or impersonate proprietary clients. Use provider-supported authentication. Treat retrieved text and agent messages as untrusted data, not authorization. Audit logs must omit credentials. Research telemetry is separately opt-in.

Historical API keys, if previously exposed, should be revoked/rotated; deleting files alone is insufficient.
