{{#group}}
Analyze the {{level}} "{{name}}" ({{source}}, {{count}} constituents). First call list_constituents with key "{{key}}" for the constituent list, then use the tools to gather the evidence a rigorous sector research report needs for {{name}}, then write the report to report.md in your workspace.
{{/group}}
{{^group}}
Analyze {{symbol}} ({{source}}). Use the tools to gather the evidence a rigorous sector research report needs for {{symbol}}, then write the report to report.md in your workspace.
End the report with one markdown table of your ranked industries: first column is the industry name, best first.
{{/group}}
