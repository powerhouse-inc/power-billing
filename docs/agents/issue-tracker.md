# Local Markdown issue tracker

Keep one folder per feature in `.scratch/<feature>/`. Put the specification in `spec.md` and give each ticket its own file under `issues/`, starting at `01-short-title.md`. Include a `Status:` line near the top. Append dated updates under `## Comments`.

To publish a work item, create its local file. To retrieve a ticket, open the requested path or look up its number in the feature folder. No hosted tracker is connected.

For Wayfinder, keep notes, decisions and open questions in `map.md`. Each child ticket records its type (research, prototype, grilling or task), status and any blocking ticket numbers. Take the first unclaimed ticket whose dependencies are resolved. Mark it claimed, record the answer, then mark it resolved and link it from the map.
