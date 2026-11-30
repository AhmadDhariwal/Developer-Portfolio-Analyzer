# Unsupported atomicity: platform settings

`settings.update` uses the existing `platformSettingsService.updateSettings` single-document compare-and-swap, retry and cache publication flow. It is not an existing multi-document MongoDB transaction. The service file and settings model are unchanged by this task.

The existing request middleware writes its settings audit asynchronously after the HTTP response. That audit cannot atomically commit or roll back with the settings CAS. The focused test forces a request-audit outage and verifies the established behavior: HTTP 200, settings remain committed, and no new settings audit row is persisted. No structured lifecycle event falsely claims transactional coupling.

Changing this boundary would require explicit approval to change settings transaction/storage semantics, including cache publication behavior. No such change is implemented. Atomic audit guarantees in this slice apply to the eight lifecycle operations listed in [AUDIT-OPERATION-COVERAGE-MATRIX.md](AUDIT-OPERATION-COVERAGE-MATRIX.md), not settings.
