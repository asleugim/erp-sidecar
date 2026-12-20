# Security Policy

## Supported Versions

Security fixes are applied to the latest minor release on the `main` branch.

## Built-in Security Practices

- **OAuth2 Token Encryption:** Always set `SIDECAR_ENCRYPTION_KEY` in production to encrypt stored `access_token` and `refresh_token` values at rest using AES-256-GCM.
- **Admin Route Protection:** Always set `SIDECAR_ADMIN_KEY` in production to protect `/_sidecar/*` endpoints (metrics, sync triggers, DLQ replay, OAuth management, BI queries).
- **Webhook Verification:** Incoming Bling webhooks are verified with constant-time HMAC-SHA256 (`crypto.timingSafeEqual`) against `X-Bling-Signature-256` (`sha256=<hex>`).
- **Network Isolation:** Run ERP Sidecar on an internal private network (Docker bridge, VPC, or localhost) when exposing transparent `/v3/*` proxy routes to internal services, and expose only `/_sidecar/webhooks/bling` publicly over HTTPS if receiving webhooks.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities. Report privately via GitHub Security Advisories ("Report a vulnerability" in the Security tab) with steps to reproduce and impact details.
