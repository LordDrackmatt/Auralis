# Security Specification: Sonora Firestore Rules

## 1. Data Invariants
1. Every document under `/users/{userId}` and its subcollections (`playlists`, `savedTracks`, `history`, `favoriteRadios`) belongs strictly to `userId == request.auth.uid`, with `request.auth.token.email_verified == true`.
2. Document IDs (`userId`, `playlistId`, `trackId`, `entryId`, `stationId`) must match `^[a-zA-Z0-9_-]+$` and length `1..128`.
3. `ownerId` and `uid` fields must equal `userId` and `request.auth.uid` on creation and remain immutable on update.
4. `createdAt` (or `playedAt` on history) must equal `request.time` on creation and remain immutable on update; `updatedAt` must equal `request.time` on create and update.
5. `trackIds` arrays on playlists are bounded to at most 200 string entries and `tags` arrays on `favoriteRadios` are bounded to at most 5 string entries, preventing unbounded document growth.
6. All string lengths, numeric ranges (`volume` 0..1, `durationMs` 1000..3600000, `bitrate` 0..1024), and enum sets (`repeatMode`, `source`) are strictly validated, and `hasOnly` prevents shadow fields.

## 2. Adversarial "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read on `/users/u1/playlists/p1`.
2. Unverified email (`email_verified: false`) writing to `/users/u1`.
3. Cross-user read/write: `uid: "u2"` reading `/users/u1/savedTracks/t1`.
4. Identity spoofing: `uid: "u1"` creating `/users/u1/playlists/p1` with `ownerId: "u2"`.
5. Shadow field injection on create: `/users/u1` with extra key `isAdmin: true`.
6. Shadow field injection on update: updating `/users/u1/playlists/p1` with `ownerId: "u2"`.
7. Oversized ID poisoning: document ID with 200 characters or `../` characters.
8. Client-spoofed `createdAt` timestamp (not equal to `request.time`).
9. Mutating immutable `createdAt` on playlist update.
10. Unbounded array poisoning: `trackIds` with 250 elements or non-string first element `[123]`.
11. Invalid `volume` out of range (`volume: 5.0`) or invalid `repeatMode: "loop"`.
12. Collection-level list query without matching owner path (`/users/u2/playlists` queried by `u1`).
