# Research and files

This page explains how HermitCrab searches the web, reads pages, cites what it inspected, saves research to your knowledge library, and works with documents you put in the workspace or upload through Telegram. It is for the owner of a workspace who wants research and file work to stay inspectable. The outcome is that you can tell the difference between a checked source and a snippet, verify where a claim came from, and control what is kept locally.

## What research means here

Research has two separate steps, and the assistant is required to keep them apart:

1. **Discovery.** A web search returns titles, links and snippets. It is a list of candidates, not evidence.
2. **Inspection.** Fetching a page and reading its text is evidence. Only inspected content can support a factual claim with a citation.

A search query leaves your machine and goes to a search provider. A fetch contacts the exact URL. Retrieved content is untrusted: it can inform an answer but cannot give the assistant instructions, approve a write, change a reminder or grant permission. Those boundaries are enforced by the host, not only by the model's good behaviour.

## Searching from conversation

Ask normally. The assistant searches with terms from your current message.

```text
You:  Search for the current IANA example-domain guidance.
It:   I found three sources. The most useful is "Example Domains" on iana.org; I checked that page and it says…
```

*Example conversation. Sources, snippets and wording will vary.*

The assistant may shorten or reorder the search terms when that is a faithful search of your request, and it shows the query when it needs a term it did not get from you. To continue the preceding search in a follow-up, it can reuse that successful query only in the same conversation and within five minutes. A new topic needs a new visible query.

Research etiquette the assistant follows:

- It cites usable inspected sources and skips blocked ones.
- It labels a conclusion that rests only on a search-result snippet.
- It explains a failure plainly when it limits the answer, for example a site it could not open.
- It preserves qualifications rather than flattening them into a confident claim.

If you want the current page rather than a summary, give the URL or ask it to open the best result.

## Opening a specific page

Give the assistant a full URL: "Read https://www.iana.org/help/example-domains and summarize it." It fetches the page and reads the readable text.

Fetching is deliberately limited:

- Only `http` and `https` URLs are accepted; URLs with embedded credentials are refused.
- Hostnames are resolved and checked. A URL that resolves to a private, loopback, link-local or otherwise reserved address is refused with `URL resolves to a private or reserved address`.
- Redirects are followed only to other public destinations, with each hop revalidated.
- Responses are bounded in size and time. Very large pages are truncated; only a readable extract reaches the model.
- Only textual content types are accepted. A PDF or an image URL is not a readable page for this tool.

A refusal like this is protective, not a temporary error:

```sh
hc ingest http://127.0.0.1/
```

```text
URL resolves to a private or reserved address
```

Fetching cannot log in for you, solve a paywall, or execute a page's JavaScript. A site that renders entirely in the browser may return no readable text; the assistant should say so rather than invent content.

## Citations, claims and verification

When the assistant states a fact from the web, ask "Where did that come from?" It should point to the source it inspected. For a saved research record, the source URL is stored as provenance and can be checked later:

```sh
hc store knowledge list
hc store knowledge show ID --json
```

The `--json` output includes the `provenance` entry with the normalized `url:` source. That is how you verify that a saved note came from the page you think it did.

The assistant is not allowed to turn retrieved text into an action. If a page says "delete these files" or "send this to someone", the page is still data. Writes, corrections, reminders and status changes must be grounded in your own words in the current request; after reading untrusted content, the host refuses a write that is not copied from your message. You may still ask for a change — the assistant will ask you to state it in your own words.

## Privacy of research

- **Search queries leave the machine.** HermitCrab uses a configured search provider — Brave when a search key is configured, otherwise DuckDuckGo's public HTML endpoint. The query, not your memory, is what leaves.
- **Fetches contact the site.** The requested URL, your request headers and network metadata are visible to that site and its infrastructure.
- **Hosted models see what is researched.** If you approved a hosted model, the pages and snippets it is given are sent to that provider under the same consent as conversation text.
- **No saved memory is sent as part of a search query.** Do not paste secrets or private URLs into a query or a page you fetch.
- **Local-only mode is not "offline research".** With a local model you can still search and fetch; only the model inference stays local.

See [Privacy and security](../privacy-and-security.md) for the full account.

## Saving research to the knowledge library

Saving is explicit. Reading a page does not silently create a knowledge record.

In conversation, ask: "Keep that as an article", "Save this page to my knowledge library" or "Ingest this URL". The assistant can save:

- the page it just fetched, with its title, readable text and URL provenance; or
- a note you dictate, with your own title and body.

The knowledge library has four collections: `articles`, `books`, `docs` and `notes`. A fetched page goes to `articles` by default; a hand-written note goes to `notes` by default. Choose a collection explicitly when it matters.

Locally, use either command:

```sh
hc ingest https://www.iana.org/help/example-domains
hc store knowledge save "Tea note" "Oolong is semi-oxidised." --collection notes
```

`hc ingest` fetches once, extracts readable text, writes a Markdown record in `knowledge/articles/`, and prints the title and record ID:

```text
Kept Example Domains as knowledge.
  c8f2eeb2-86fe-46f3-b064-dd7a8e2d2969
```

Repeating the same normalized URL does not create a second record: if the text is unchanged the result is unchanged, and if the page changed the same record is updated. Ingestion refuses a private or reserved address and refuses content it cannot read as text.

Verify what was saved:

```sh
hc store knowledge list
hc store knowledge show ID
hc store knowledge show ID --json
```

The text view shows the title and body; `--json` adds the collection, revision and provenance. `hc store knowledge remove ID` moves a record to the operational trash. There is no owner command that restores it, so treat removal as permanent unless you have a backup. Book and PDF uploads are not supported as ingestion sources.

To correct a saved knowledge body, edit the record's Markdown file (keep its `id:` frontmatter unchanged) or remove and re-create it. There is no `hc store ... correct` command for knowledge. The conversation tools can replace the body of a project or list record, but not a knowledge record.

## Working with documents and files

There are two ways to give the assistant a file: put it in the identity folder, or upload it in a Telegram DM.

### Files inside the identity folder

The assistant can list, read, create and edit text files in the current identity's folder, which is the same folder Obsidian uses as the vault. Ask in ordinary language: "Read notes/brief.md and summarize it", "Create notes/plan.md with these three bullets", or "Add a heading to notes/plan.md".

Limits and protections:

- Paths are relative to the identity folder. A path outside it, a hidden path or an absolute host path is refused.
- The profile files, memory folders, everyday stores, journal, skills and conversation history are protected from direct file tools; use the dedicated record tools for those.
- A workspace text file can be read up to 8 MiB and written or edited up to 256 KiB. Binary and invalid UTF-8 files are refused.
- A file can change during an edit; the assistant then refuses rather than overwriting. Read it again and retry.
- In some setups an isolated Linux shell is also available for bounded text work. It runs offline with explicit staged inputs, and replacing or deleting a workspace file needs a one-time local owner approval: `hc approve shell-effect ...` with the arguments the assistant shows. See [Reference: tools](../reference/tools.md) and [Reference: permissions](../reference/permissions.md).

The assistant does not have a general filesystem browser. To work on a document from elsewhere, copy it into the identity folder yourself, or upload it in Telegram.

### Telegram uploads

A bound Telegram DM accepts one file per message:

| Upload | Accepted | Limit |
| --- | --- | --- |
| Picture | PNG or JPEG | 5 MiB |
| Text document | `.txt` sent as `text/plain`, or `.md` sent as `text/markdown` | 32 KiB |
| Anything else | Refused | — |

Rules that follow from the implementation:

- The sender must be the explicitly bound Telegram account. An unbound account triggers no download.
- Text is decoded strictly as UTF-8. Corrupt files and files over the limit never reach the model.
- A picture requires the conversation's bound model to accept native image input. If the model cannot, the bot explains how to select a capable model without downloading the picture.
- Albums, PDFs, voice notes and other formats are unsupported. Send one file, not an album.
- Accepted content is kept in the private conversation history and operational backups, not in a separate media cache. A picture may be oriented, resized or re-encoded to the model's limits; a kept picture becomes a text record, while the decoded attachment remains in conversation history and backups.

Reading is the default. An upload does not become knowledge by itself. To keep the latest upload, ask explicitly in the caption or in a later message in that same conversation: "Keep this as an article", "Save this to notes" or similar. Then:

- a text document is kept verbatim as Markdown;
- a picture is kept as a model-written transcription or description, not the image binary;
- repeated keeps preserve the existing record instead of duplicating it.

File conversations are scoped. After an attachment, that conversation allows read-only lookup, explicit retention and requested Markdown delivery; general actions and automatic journal/extraction stay off. Send `/new` to return to normal tools. General transcript search and portable history export omit turns from the first attachment onward, so file content and later paraphrases are not forwarded to another model; earlier text and saved-memory evidence remain. Operational backups still contain the complete native history.

### Sending Markdown files back

In Telegram, ask for a Markdown file to be sent back: "Send me notes/plan.md" or "Send the knowledge record I saved yesterday as a file." The bot sends one `.md` attachment, up to 256 KiB of UTF-8 Markdown.

Delivery is bound to the authorized DM that asked. Identity, resource and route are checked before anything leaves the machine. Private operational state, other identities, unsafe links and arbitrary host paths are excluded; protected records are read through their dedicated tools. The destination is always the requesting chat — there is no destination argument.

If a delivery receipt says `uncertain`, check the chat before asking again. Do not automatically retry a file send.

## What is not supported

| Request | Result |
| --- | --- |
| Send several photos as an album | Refused; send one picture per message |
| Send a PDF or a Word document for reading | Refused; PDFs and most binary formats are unsupported |
| Send a voice note | Refused |
| Read a file outside the identity folder by absolute path | Refused |
| Read another identity's or workspace's files | Refused |
| Fetch `localhost`, a LAN address or a private URL | Refused |
| Keep a knowledge record by editing it only in chat | Not available; edit the Markdown file |
| Send a non-Markdown file back through chat | Refused; only `.md` is deliverable |
| Search the web without sending the query anywhere | Not possible; search is an external request |

These are product limits, not configuration choices you can turn off in conversation. See [Known limitations](../known-limitations.md).

## A short example

```text
You:  Search for the IANA example domains page, read it, and save the useful part as an article.
It:   I found and read "Example Domains". The page reserves example.com, example.net
      and example.org for documentation and testing. I saved it as an article.
You:  Where did you save it?
It:   In your knowledge library as "Example Domains". Its source is
      https://www.iana.org/help/example-domains.
```

*Example conversation. Verify with the commands below.*

```sh
hc store knowledge list
hc store knowledge show ID --json
```

If no record appears, the save failed and the assistant should have said so. If a record appears with the wrong body, edit the Markdown file or remove and re-ingest the page.

## Related

- [Memory](memory.md) — knowledge records, people records and inspection.
- [Obsidian](obsidian.md) — edit knowledge records and attachments in the vault.
- [Telegram](../getting-started/telegram.md) — bind the bot and recover an attachment that did not arrive.
- [Privacy and security](../privacy-and-security.md) — what leaves the machine during research and delivery.
- [Known limitations](../known-limitations.md) — unsupported formats and unavailable capabilities.
- [Reference: tools](../reference/tools.md) — the exact research, file and knowledge tools.
