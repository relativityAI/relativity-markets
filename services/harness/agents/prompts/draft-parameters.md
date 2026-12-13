An investor describes their philosophy:
"""
{{persona}}
"""

{{#tools}}
The evaluator will have these data tools available. Name the relevant ones inside each item's "content" so the scorer knows which data sources to look for while researching that aspect:
{{tools}}
These tools are recommended — use your own judgment to reference only the tools that genuinely fit each aspect.
{{/tools}}

Draft exactly {{count}} distinct qualitative evaluation parameters — {{scope}} — that match this philosophy.
Each item must be JSON: {"parameter": "<short name>", "content": "<1-3 sentence checklist guidance for scoring this parameter, listing which data tools the scorer should look at>", "weightage": <integer 1-10 importance>}.
Respond with ONLY the JSON array. No markdown fences, no commentary.
