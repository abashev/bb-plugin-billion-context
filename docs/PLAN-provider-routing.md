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

## Verification

- Type checking, lint, all 166 tests and the production build passed.
- In headless Chrome with the built app and a simulated bb runtime, checked
  section order, the empty endpoint placeholder, provider visibility on
  reconnect, and a delayed meter update arriving after disabling Claude.
- The bb test host launched bili 0.1.219 with isolated storage. Claude Code
  2.1.345 streamed a response from a local test gateway and resumed the same
  session. After the first turn the plugin wrote one model under the full
  gateway URL. On resume bili reported a 400000-token context window.
- A synthetic Anthropic stream requested compression and decompression
  through bili without client hooks or MCP. All six original messages were
  recovered. The Codex resolver supplied its four variables.
- Live provider accounts, parallel Claude subagents and a running bb
  installation were outside these isolated checks.
