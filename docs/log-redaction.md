# Log redaction

The HTTP access and error logger masks common sensitive structured field names
and recognizable credential, CPF and CNPJ formats. The access-log callback
receives the sanitized entry as well. Postgres idle errors and CLI fatal/shutdown
errors report only the error kind, avoiding raw exception messages.

The helper is not a general-purpose data-loss prevention system. Arbitrary
secrets in unlabelled text cannot reliably be detected. Do not pass raw
credentials, request bodies or provider responses to logging APIs. CLI command
results are intentional output and are not modified by this change.

No OpenTelemetry exporter is installed by this change. Future span attributes
should be allowlisted and sanitized before export.
