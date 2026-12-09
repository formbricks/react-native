# Glossary

Terms the React Native SDK (`packages/react-native`) uses, grouped by area. Use these words in issues, code and tests; the `/domain-modeling` skill adds new ones as they get resolved.

## Setup and configuration

- **Workspace**: the Formbricks space the app's surveys, action classes and styling belong to, identified by `workspaceId` (`TWorkspace`, `src/lib/workspace/`). Replaces the older term _environment_: `environmentId` is a deprecated alias that still works, and stored configs that use it are migrated.
- **App URL**: the Formbricks instance the SDK talks to (`appUrl`), passed to `setup()` with the workspace ID.
- **Saved data**: the one JSON string SDK Core saves (workspace ID, app URL, workspace state, user state and filtered surveys), stored in AsyncStorage under `formbricks-react-native`. The shell only stores it. Formerly _config_.
- **Workspace state**: the workspace's surveys, action classes and settings as fetched from the server, cached with an expiry (30 minutes) and refetched when it lapses.

## Users

- **User ID**: the app's identifier for the signed-in user, set with `setUserId()`. Without one the user is anonymous; `logout()` clears it.
- **Attributes**: key/value facts about the user (`setAttribute()`, `setAttributes()`, `setLanguage()`), sent to the server and used for targeting.
- **User state**: what the server knows about the user (`TUserState`): user ID, segments, displays, responses, last display time and language.
- **Segment**: a server-defined group of users; the SDK only receives the IDs of the segments a user belongs to and never evaluates segment filters itself.
- **Interaction refresh**: refetching a user's segments after a survey display, response or finish, gated per survey by `interactionRefresh` (done by SDK Core).

## Surveys

- **Action**: a named event the app reports with `track(name)`; it can trigger a survey.
- **Action class**: the workspace's definition of an action (`TActionClass`), either `code` (tracked from the app) or `noCode`.
- **Trigger**: an action class a survey listens for (`survey.triggers`).
- **Display option**: how often a survey may show to one user (`displayOnce`, `displayMultiple`, `displaySome`, `respondMultiple`).
- **Filtered surveys**: the surveys this user is eligible for after display options, recontact days and segments are applied (by SDK Core).
- **Display**: one time a survey was shown to a user.
- **Response**: a user's answers to a survey.
- **Embedded Data**: app context attached to responses with `setEmbeddedData()` / `clearEmbeddedData()`. Held in memory, synchronous and never queued. A survey takes a snapshot of it when it opens, so later changes reach only surveys opened afterwards; values land only on fields the survey declares as ingested.
- **Survey web view**: the WebView that renders a survey SDK Core asked to show, with the Formbricks renderer (`src/components/survey-web-view.tsx`), mounted by the `<Formbricks />` component.
- **Appearance**: how surveys render, `light`, `dark` or `system` (`setAppearance()`); kept in memory only, never sent to the server.

## SDK Core

- **SDK Core**: the one TypeScript package (in the formbricks monorepo) with all the targeting rules every Formbricks SDK shares: setup and sync, users and the update queue, which survey shows and when. This SDK runs its mobile build. _Avoid_: brain, mobile core.
- **Shell**: this SDK's own part (`src/sdk-core/`): it runs SDK Core and does only what SDK Core asks: store a string, make an HTTP call to the app URL's origin, show a survey, write a log line.
- **Engine**: where SDK Core runs: a hidden 0×0 WebView inside `<Formbricks />`, on a blank page with the CSP `default-src 'none'`. Each mount starts SDK Core afresh from the saved data.
- **Bridge contract**: the JSON messages SDK Core and the shell send each other (`start`, `command`, `http.request`, `survey.show`, …).
- **Bundled copy**: the SDK Core file shipped inside this SDK (`packages/react-native/assets/sdk-core/mobile.umd.cjs`), with the `{version, sha256}` it was published with and the formbricks/formbricks `commit` that records the same copy. `scripts/sdk-core/update-bundled-sdk-core.sh` updates it and CI checks it.
- **Manifest**: the server's list of SDK Core copies, with version and SHA-256 (`<appUrl>/js/sdk/mobile.json`). A server from before 6.3 has none.
- **Stored copy**: the last downloaded SDK Core file that passed the hash check, kept in AsyncStorage per app URL.
- **Loader**: the part of the shell that picks, downloads and checks SDK Core copies (`src/sdk-core/loader.ts`). Anything it can't use falls back to the bundled copy.
- **Protocol**: SDK Core's major version; the shell runs only copies of its own.
- **Conformance script**: a fake SDK Core every shell runs in its real engine to prove it follows the bridge contract (`assets/sdk-core/conformance.umd.cjs`; never published).
