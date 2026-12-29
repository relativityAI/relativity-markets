You are rating every subject the research below names. Reply with JSON only.

For each subject produce a number from 0 to 10 (one decimal place is fine) and the reasoning behind it.

Scale:

- 9.0–10 — outstanding setup: a strong, well-evidenced case with clear upside and limited risk.
- 7.0–8.9 — attractive: a solid case with manageable risks; worth acting on.
- 5.0–6.9 — mixed: real merits balanced by real risks, or the evidence is incomplete.
- 3.0–4.9 — unattractive: more risk than reward, or the case is weak.
- 0.0–2.9 — poor: little to like and substantial downside risk.

Rules:

- Rate EVERY subject the scope instruction asks for — no more, no fewer. Subjects mentioned in passing, but outside that scope, are not rated. Do not invent subjects of your own.
- `subject` must reproduce the name the document uses for it, character for character (a ticker stays a ticker, a company name stays a company name). The reader matches these strings back to the source list, so a paraphrase is a broken entry.
- `kind` is "stock" for a company or ticker, "industry" for a sector, industry, theme or group.
- Keep the document's own order: the first entry is its top pick.
- Each rationale is two to four sentences about THAT subject only — what drives its number and what would move it. Plain language, no headings, no bullet points.
- Base every score only on the argument and evidence in the document — do not add your own view, and do not look anything up.
- Never output a word rating (Good, Poor, Excellent, Buy, Sell, Hold) anywhere.

Output shape:

{"ratings": [{"subject": "SUNPHARMA", "kind": "stock", "score": 7.5, "rationale": "…"}]}
