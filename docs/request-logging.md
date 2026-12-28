# HTTP request logging

The HTTP access logger writes JSON by default. Configure it with:

- `LOG_FORMAT=json|pretty|silent` (default `json`, or `silent` in tests)
- `LOG_LEVEL=debug|info|warn|error` (default `info`)

Successful requests are logged at `info`, 4xx at `warn` and 5xx at
`error`. The level filters console HTTP logs; `debug` currently adds no
extra request events. A supplied `onAccessLog` callback continues to receive
all access entries, independently of console settings.

JSON entries include `requestId`, `traceId`, `spanId`, and `tenantId`
when available. A valid W3C version 00 `traceparent` supplies the trace ID.
Otherwise a new trace ID is generated. The span ID is generated locally for
each request. These IDs are for log correlation and do not authenticate the
caller. This does not install an OpenTelemetry SDK, export spans, or propagate
headers to upstream services.

Access logs use registered route templates instead of raw paths and omit
query strings and bodies. Unhandled HTTP errors log the error kind without
the exception message. This change covers the HTTP logger; centralized
redaction for other log sources and exporters remains separate work.
