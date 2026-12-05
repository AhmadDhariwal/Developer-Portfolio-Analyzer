# Search session isolation

The owner key is derived from the current AuthService user and token and the tenant context. Two accounts with the same GitHub username keep independent caches. A generation change invalidates responses even if the owner later returns to the same account and workspace. An HTTP subscription is cancelled on an ownership change, and the callback checks the generation and live owner before writing. Debounced search reads the latest query, so a queued event cannot reopen a search cleared by logout.

Regression coverage exercises delayed results, changes to the active query, closing and clearing search, reverse response order for accounts sharing a handle, account switching, token rotation and logout. The browser fixture checks that no request occurs before interaction and that the new account's visible results survive attempted late delivery of the old request.
