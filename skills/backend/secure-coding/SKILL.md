# Secure coding

Follow untrusted data from where it enters to where it has an effect. A weakness needs both ends and a path between them.

## Method
1. List the entries: requests, command arguments, files, environment values, messages from other systems, stored data that a user once supplied, and text written by a language model.
2. List the dangerous ends: queries, process calls, file paths, HTML, outgoing addresses, deserializers, logs and permission decisions.
3. For each path, find the check that stops misuse. Confirm that it runs on every route and that its result is used.
4. State who the attacker is and what they gain. If they already hold that power, it is not a finding.

## What to check
- **Queries and processes:** values are passed as parameters. Process arguments are a list, without a shell. A value that starts with "-" can still become an option.
- **Paths:** resolve the full path, including links, and then compare it with the allowed folder plus a separator. A plain prefix test accepts "/data-old" for "/data". On Windows, consider case, backslashes, drive letters and reserved names.
- **Access:** the server checks the action and the specific record. A hidden button or a hard-to-guess id is not a check.
- **Requests to local servers:** other websites can reach localhost through the browser. Check Host and Origin.
- **Secrets:** not in code, URLs, command lines, logs or error messages. Use a secure random source and compare in constant time.
- **Parsing:** limit size before reading, reject unknown fields, and watch for regular expressions that become very slow.
- **Failure:** an error inside a check must deny.

## Typical mistakes
Validating one form of a value and using another. Checking first and using later, while the target can change. Block lists. Reporting a risky function although only constants reach it.

## Hand over
For each weakness: entry, path, end, attacker, effect, and the smallest fix at the right place. Never repeat a secret you found. Give its location and advise replacing it.
