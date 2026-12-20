# Security and responsible reporting

**Host probe warning.** At the recorded isolation-gate revision, the default test suite and isolation commands invoke a probe on the test host that attempts to overwrite and remove fixed paths. Read the [affected commands and precautions](docs/SECURITY.md#host-probe-warning) before testing. Use [targeted checks](CONTRIBUTING.md) for routine development pending remediation.

Rig is a local prototype. Use fictional records, fake credentials and disposable checkouts only. Do not expose its Docker fixture to a network or connect company systems. Review the [security design](docs/SECURITY.md) and [recorded scope of verification](docs/ACCEPTANCE.md).

## Reporting a concern

Do not publish sensitive details, customer data, passwords or reproduction material in a public issue. Use a verified private maintainer channel if available. A dedicated channel and supported release policy still need to be established before distribution. Include the affected revision, environment, observed impact and a minimal synthetic reproduction where safe. Never attach credentials, private logs or checkout contents.
