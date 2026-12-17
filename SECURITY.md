# Security

Lumen's promise is that photos never leave the device. Anything that breaks it is a security problem, for example:

- a way to make Lumen send a photo, a thumbnail, a file name, a search or any other data to another site;
- a file (a photo, its metadata, a Google Takeout `.json`, a saved `.lumen-index`) that makes Lumen run script or show markup of the attacker's;
- a way around the Content Security Policy of the production build;
- a file being changed, moved or deleted without the user confirming it.

## Reporting

Please do not open a public issue for these. Use **Report a vulnerability** on the repository's [Security tab](https://github.com/Aaryanxvi/lumen-photo-search/security/advisories/new), which reaches the maintainer privately. Say what you did, what happened and which browser you used.

You should hear back within a week. Fixes go to the main branch and are deployed from it; there are no older versions to patch.

## Out of scope

- The models and libraries Lumen downloads or bundles: report those to their own projects (see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)), and tell us if Lumen should stop using a version.
- Copies of Lumen hosted by other people.
