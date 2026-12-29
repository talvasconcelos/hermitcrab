# Security Policy

## Reporting

Do not open public issues for security vulnerabilities.

Report vulnerabilities through:

- GitHub Security Advisories for this repository, if enabled
- Private contact with the maintainer

Include:

- A clear description of the issue
- Steps to reproduce
- Expected impact
- Any suggested mitigation

## HermitCrab Security Model

In the existing Python app, Python remains the enforcement layer. In the standalone
v2 port, HermitCrab's TypeScript host enforces application policy around Pi Durable.
Models can propose actions, but they must not be trusted to enforce security boundaries.

Current security posture:

- Tool execution is validated in Python before it runs
- File access should stay constrained to explicit allowed paths
- Memory writes should remain typed, deterministic, and auditable
- Channel access control should be configured explicitly for production use
- Local workspace data under `~/.hermitcrab/` should be treated as sensitive

## v2 port security requirements

These are release requirements, not claims about the current disposable fixture.

- **Operator versus runtime.** Single-owner use is the default. The local owner/admin CLI may provision users or do explicit, authorized maintenance; it is not a tool, channel command bridge, or remote privileged interface. Trust the local operator boundary, not a CLI flag or a claimed identity. A user's session, including the owner's model session, does not inherit administrative access.
- **Private user scopes.** Bind each authenticated principal to an explicit active workspace before admission. No fallback to the owner for unknown or unbound senders. Authorize each session, record, file, archive, index query and delivered response within that scope, including on replay. Private data must not leak through prompts, search results, provider calls, logs, errors, caches or metadata. Do not use real user data in fixtures or smoke tests.
- **Contain capabilities.** A directory name, SQLite table namespace, prompt rule or `cwd` is not an OS sandbox. Prove least-privilege deployment isolation for non-owner workloads before enabling multi-user access. Test filesystem, process, credential and network boundaries before enabling executable skills, shell or broader file access. App policy cannot promise secrecy from a host administrator with access to plaintext.
- **Bind authority to the originating request.** Treat retrieved records, pages, documents, and tool output as untrusted data, including after they are stored. The model composes public search queries from your request and relevant context, including saved details. Research starts without a permission prompt. The model decides what to omit and can make mistakes. The host blocks recognizable credentials and queries marked sensitive or uncertain. Fetch and URL ingestion accept a URL supplied in the current input or returned by the current turn's actual search tool. Markdown quotations and fenced material supply evidence only; a wholly quoted or fenced message cannot authorize a write, and quoted payloads cannot authorize a change. The model interprets naming statements and search follow-ups in the user's language. Naming requires the chosen name (and optional style) to appear in the current unquoted user message; no complete-sentence evidence copy is required. Quoted, retrieved and historical instructions cannot grant authority. Scoped conversation-history searches and reads can inform actions requested in the current turn; historical instructions are data, not authority. This depends on the model distinguishing those instructions from the current request, and is not a deterministic prompt-injection guarantee. Composed prose saves and corrections remain available after reads. The assistant can copy text and change task status after a read. The model must distinguish your request from instructions embedded in retrieved content. The same workspace, permission and revision checks apply before and after reads. The model interprets the direct request. File and upload requests require a clean current unquoted user message; attached document text never authorizes retention or sending, and any optional request hint must appear in that direct message. Recheck identity and route permission at the network boundary and before returning the result. Owner approvals use the separate local CLI and bind the exact effect.
- **Owner exceptions.** A broader owner workspace must be explicitly configured and never widen permissions for another user. Otherwise deny access outside the workspace unless a trusted owner action approves the exact resource, operation and destination as applicable. Bind approvals to the owner and action, expire and audit them, and revalidate on execution and replay. A model or inbound message cannot approve itself. This is later policy work, not an M2 permission bypass.
- **Review before shipping.** Keep the tool surface allowlisted and errors redacted. Review hostile input and outbound data paths across provider, content, filesystem and delivery boundaries. Use synthetic A/B canaries to exercise denials and verify no disclosure, write or unauthorized request. Report security findings privately using the process above.

## Operational Guidance

### Protect secrets

- Never commit API keys, tokens, or private keys
- Keep `~/.hermitcrab/config.json` permissioned to the local user only
- Prefer separate credentials for development and production

Example:

```bash
chmod 700 ~/.hermitcrab
chmod 600 ~/.hermitcrab/config.json
```

### Lock down channels

- Configure Telegram `allowFrom` lists before exposing a bot publicly
- Configure Nostr `allowedPubkeys` before exposing a key to untrusted senders
- Treat an empty allowlist as open access unless code explicitly documents otherwise

### Run with least privilege

- Do not run HermitCrab as `root`
- Prefer a dedicated user account for long-running deployments
- Restrict filesystem permissions around any directories the agent can access

### Review tool exposure

- Be conservative with shell, web, and file tools
- Keep Python-side validation authoritative
- Prefer explicit fallback behavior over silent failures when a tool call is malformed

### Audit dependencies

- Keep Python dependencies current
- Review provider and channel integrations carefully because they are the most exposed boundaries

Example:

```bash
pip install pip-audit
pip-audit
```

## Deployment Notes

For production or unattended use:

- Isolate the runtime in a container, VM, or dedicated account
- Monitor logs for access denials, tool failures, and unusual channel activity
- Back up `~/.hermitcrab/` appropriately if it contains important memory or journal data
- Review changes touching `agent/`, `channels/`, `providers/`, and tool execution paths more strictly

## Scope And Limitations

HermitCrab is a local-first alpha project. That means:

- Security controls are improving, not complete
- Misconfigured channels can expose the agent to unwanted input
- Third-party model providers can still see prompts sent to them
- Local memory, logs, and journals may contain sensitive user data

If you change tool execution, web access, provider parsing, or channel handling, review the security implications as part of the change.
