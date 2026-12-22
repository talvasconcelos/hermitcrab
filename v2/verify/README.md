# Verification properties

This directory is development evidence, not part of the published package.

- `properties.test.mjs` is the reproducible property check for the memory and reminder contracts.
- `ledger.tsv` records each property, its covered source files, the command that checks it, and the latest result.
- `history.tsv` records run history for the ledger entries.
- `red/` and `mutation/` retain generated mutation traces and reports from earlier revisions. They are historical evidence; run the property test directly for a current result.

Run the properties from the package directory after building:

```sh
node --disable-warning=ExperimentalWarning --test verify/properties.test.mjs
```
