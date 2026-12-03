# DPA P1.7D.1 — Remaining Limitations & Remediation Scope

1. **Targeted Remediation Required Before P1.7E (`P17D1-DEF-01` — Minor UI Text Encoding Defect):**
   - Double-encoded UTF-8 sequences (`Â·` instead of `·`, `â€¦` instead of `…`) appear in two P1.7D-modified HTML templates:
     - [sa-organization-detail.component.html](file:///c:/Users/ahmad.hassan/Desktop/Developer-Portfolio-Analyzer/frontend/src/app/features/super-admin/organizations/sa-organization-detail.component.html) (lines 5, 49, 62)
     - [sa-platform-activity.component.html](file:///c:/Users/ahmad.hassan/Desktop/Developer-Portfolio-Analyzer/frontend/src/app/features/super-admin/activity/sa-platform-activity.component.html) (lines 11, 53, 71, 111, 121)
   - Root cause: PowerShell `Get-Content` without `-Encoding UTF8` during P1.7D formatting. Easily resolved in a tiny targeted remediation commit without touching backend or API contracts.

2. **Mobile Resize Navigation Auto-Collapse Behavior (Pre-existing `P1.7B.3+P1.7C` Behavior):**
   - `SaShellComponent` sets initial mobile collapse only inside `ngOnInit()` (`window.matchMedia('(max-width: 640px)').matches`). Resizing an already-open desktop window down to `390×844` keeps the mobile drawer expanded until toggled, though page width stays bounded (`390px`, zero horizontal overflow).

3. **Local Functional Acceptance vs. Live Production Infrastructure:**
   - All backend, API, and browser verifications in P1.7D.1 executed against an **isolated disposable MongoDB replica set**, an **in-process Express server**, and **compiled local Angular assets**.
   - Live production MongoDB clusters, managed Redis (`REDIS_URL`), Backblaze B2 object storage buckets, SMTP/SendGrid credentials, third-party API providers (GitHub, News, Jobs, OpenAI/Groq/Gemini/Anthropic/xAI), multi-instance Prometheus scraping, and production background worker pods remain **outside local acceptance scope** and require environment-specific staging/ops verification prior to production release.
