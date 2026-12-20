# Provider routing

[Specification](../SPEC-provider-routing.md)

1. Extend stored settings and the RPC contract. Test upgrades, independent
   switches, clearing fields and invalid URLs. Resolve the same validated
   Claude endpoint for launches and model declarations. Keep a failed stored
   override visibly invalid until the user corrects or clears it.
2. Share the local host and bili health check. Test both providers against
   a fake bb host and an external loopback listener. Preserve Codex's four
   entries and require no certificates for Claude Code. Check remote hosts,
   absent certificates, failed probes and edits during a probe.
3. Replace the pair of JSON keys with one route per provider. Check the
   switch again before writing. Test path prefixes, existing values, queued
   writes and endpoint changes. Leave older keys for manual editing.
4. Gate meter history and updates by provider and global setting. Notify
   open composers when either changes. Invalidate pending responses before
   reloading so a slow request cannot restore a hidden meter.
5. Group settings by connected provider. Show the empty endpoint field only
   for enabled Claude Code. Keep the shared editor and put logs last.
   Update usage documentation and check the rendered controls.

Run focused tests after each change, then run type checking, lint, all
tests and the bb build. Use disposable files and free loopback ports for
runtime checks. Keep the user's bb instance and client profiles unchanged.
