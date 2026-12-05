# P1.8G.2 implementation

The Navbar starts its existing GitHub repository request on search interaction. The response updates repository and language suggestions for the latest active query. Closing or clearing search suppresses late updates to the dropdown.

Search ownership incorporates the authenticated principal, current token, account role and organization, and active organization, team and membership role. Changes cancel the request, advance the generation and clear the cache and dropdown. Angular's destroy lifecycle also ends the subscription. Request callbacks compare both ownership and generation before updating the cache. The token is used only for an in-memory comparison.

The browser verifier now requires a visible workspace search field and a visible Dashboard suggestion during the existing Jobs check. A separate browser scenario holds responses for the real GitHub URL at the CDP network boundary while exercising the actual login, search and logout UI. The fixture runs use distinct expected repository labels.

The warm benchmark adds a second lap to each journey and records browser frame-aligned readiness, document navigation and paint entries, renderer counters, API waterfalls, and transferred bytes. The original discovery, lazy recruiter and Internal Jobs changes remain in the staged snapshot.
