# Security Policy

## Supported Versions

Security fixes are actively maintained and released for the latest minor release on the `main` branch:

| Version | Supported |
| ------- | --------- |
| `0.3.x` | Yes       |
| `0.2.x` | Security critical only |
| `< 0.2` | No        |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Report vulnerabilities privately through GitHub Security Advisories:

- **Private Advisory Form:** https://github.com/asleugim/erp-sidecar/security/advisories/new
- **Security Overview & Advisories:** https://github.com/asleugim/erp-sidecar/security

Please include:
1. A clear description of the vulnerability and affected endpoints, providers, or modules.
2. Steps to reproduce or a minimal proof of concept (never include real production credentials or tokens).
3. Potential impact and any suggested remediation.

### Response & Coordinated Disclosure Policy

- **Acknowledgement:** Within **48 hours** of receiving your report.
- **Triage & Assessment:** Within **5 business days**, we will confirm severity and coordinate a fix plan.
- **Remediation Target:** Critical/High issues are targeted for patch release within **7 to 14 days**.
- **Disclosure:** Once a patch is released, we will publish a GitHub Security Advisory crediting the reporter (unless anonymity is requested).

## Built-in Security Practices

- **OAuth 2.0 Token Encryption:** Always set `SIDECAR_ENCRYPTION_KEY` in production to encrypt stored `access_token` and `refresh_token` values at rest using AES-256-GCM with `scrypt` key derivation.
- **Fail-Closed Access Control & Tenant Isolation:** In `GATEWAY_MODE=live`, all protected `/_sidecar/*` and ERP proxy routes (`/v3/*`, `/v1/*`) fail closed (`403`) unless `SIDECAR_ADMIN_KEY` or per-tenant `SIDECAR_TENANT_KEYS` is configured. `SIDECAR_ALLOWED_TENANTS` enforces an explicit tenant allowlist, and tenant-scoped keys are restricted to their bound tenant and blocked from global admin routes.
- **Webhook Verification (Header-Only Tokens):** Incoming webhooks are verified with constant-time HMAC-SHA256 (`crypto.timingSafeEqual`) across Bling (`X-Bling-Signature-256`), Conta Azul (`X-CA-Signature-256` with 5-minute anti-replay and 24-hour dual-`v1` rotation), and Mercado Pago (`x-signature` manifest). Shared webhook tokens (Olist, Mercado Livre, Evolution) are accepted **strictly via HTTP headers** (`?token=` query strings are rejected with HTTP `400` to prevent log leakage).
- **Supply-Chain Security:** Automated CI, CodeQL static analysis, OpenSSF Scorecard checks, Dependabot security updates, and SHA-pinned GitHub Actions run continuously on `main`.
- **Network Isolation:** Run ERP Sidecar on an internal private network (Docker bridge, VPC, or localhost) when exposing proxy routes to internal services, and expose only `/_sidecar/webhooks/*` publicly over HTTPS when receiving upstream webhooks.
